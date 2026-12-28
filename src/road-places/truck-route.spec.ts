import type { ConfigService } from '@nestjs/config';
import { AddressSearchService } from './address-search.service';
import { decodeLine } from './flexible-polyline';
import type { HereQuotaService } from './here-quota.service';
import { readPostcode } from './postcode';
import { simplify, type LatLng } from './geo';
import { TruckRouteService } from './truck-route.service';

const config = (key?: string) =>
  ({ get: () => key }) as unknown as ConfigService;
const quota = { take: jest.fn() };
const asQuota = quota as unknown as HereQuotaService;
beforeEach(() => quota.take.mockReset().mockResolvedValue(true));

/** The example of HERE's own description of the format. */
const PACKED = 'BFoz5xJ67i1B1B7PzIhaxL7Y';
const UNPACKED: LatLng[] = [
  [50.10228, 8.69821],
  [50.10201, 8.69567],
  [50.10063, 8.6915],
  [50.09878, 8.68752],
];

const fetchMock = jest.spyOn(global, 'fetch');
afterEach(() => fetchMock.mockReset());
afterAll(() => fetchMock.mockRestore());

describe('decodeLine', () => {
  it('reads the line HERE sends', () => {
    expect(decodeLine(PACKED)).toEqual(UNPACKED);
  });
  it.each(['', 'BF!', 'CFoz5xJ'])('refuses "%s"', (text) => {
    expect(() => decodeLine(text)).toThrow();
  });
});

describe('TruckRouteService', () => {
  const service = (key?: string) => new TruckRouteService(config(key), asQuota);
  const STOPS: LatLng[] = [
    [52.41, 16.93],
    [52, 13],
    [52.37, 9.73],
  ];

  const section = (waypoint?: number, notices?: unknown[]) => ({
    summary: { length: 100_400, duration: 5_400 },
    polyline: PACKED,
    arrival: { place: { waypoint } },
    notices,
  });
  const answer = (...sections: unknown[]) =>
    fetchMock.mockResolvedValue(Response.json({ routes: [{ sections }] }));

  it('asks nobody without a key or past our limit', async () => {
    expect(await service().route(STOPS)).toBeNull();
    quota.take.mockResolvedValue(false);
    expect(await service('k').route(STOPS)).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('gives a leg between each two stops, a ferry within its own', async () => {
    // Road, ferry, road to the stop in the middle; then the rest.
    answer(section(), section(), section(0), section());
    const got = await service('k').route(STOPS);
    expect(got).toMatchObject({
      km: 402,
      minutes: 360,
      legs: [
        { km: 301, minutes: 270 },
        { km: 100, minutes: 90 },
      ],
      limits: [],
    });
    expect(got?.line[0]).toEqual(UNPACKED[0]);
    expect(got?.line.at(-1)).toEqual(UNPACKED.at(-1));
    const { searchParams } = new URL(fetchMock.mock.calls[0][0] as string);
    expect(searchParams.get('transportMode')).toBe('truck');
    expect(searchParams.get('origin')).toBe('52.41,16.93');
    expect(searchParams.getAll('via')).toEqual(['52,13']);
    expect(searchParams.get('destination')).toBe('52.37,9.73');
    expect(searchParams.get('vehicle[height]')).toBe('400');
    expect(searchParams.get('vehicle[grossWeight]')).toBe('40000');
    expect(searchParams.has('avoid[features]')).toBe(false);
  });

  it("asks with the truck's own size and roads to avoid", async () => {
    answer();
    await service('k').route(STOPS, {
      height: 2.8,
      weight: 7.49,
      avoidFerries: true,
    });
    const { searchParams } = new URL(fetchMock.mock.calls[0][0] as string);
    expect(searchParams.get('vehicle[height]')).toBe('280');
    expect(searchParams.get('vehicle[grossWeight]')).toBe('7490');
    expect(searchParams.get('avoid[features]')).toBe('ferry');
  });

  it('names the signs the truck breaks, each once', async () => {
    const weight = {
      severity: 'critical',
      details: [{ maxGrossWeight: 3500, maxWeight: { value: 3500 } }],
    };
    answer(
      section(0, [weight, { severity: 'info', details: [{ maxHeight: 390 }] }]),
      section(undefined, [
        weight,
        { severity: 'critical', details: [{ maxHeight: 380 }] },
      ]),
    );
    expect((await service('k').route(STOPS))?.limits).toEqual([
      '3.5 t',
      '3.8 m',
    ]);
  });

  it('gives up quietly when HERE refuses, is down or finds no road', async () => {
    fetchMock.mockResolvedValueOnce(new Response('', { status: 403 }));
    expect(await service('k').route(STOPS)).toBeNull();
    fetchMock.mockRejectedValueOnce(new Error('down'));
    expect(await service('k').route(STOPS)).toBeNull();
    fetchMock.mockResolvedValueOnce(Response.json({ routes: [] }));
    expect(await service('k').route(STOPS)).toBeNull();
  });
});

describe('AddressSearchService', () => {
  const search = new AddressSearchService(config('k'), asQuota);

  const item = (postalCode: string, label = postalCode) => ({
    address: { label, postalCode },
    position: { lat: 51.1, lng: 16.9 },
  });
  const answer = (...items: unknown[]) =>
    fetchMock.mockResolvedValueOnce(Response.json({ items }));
  const asked = (n = 0) =>
    new URL(fetchMock.mock.calls[n][0] as string).searchParams;

  it('gives labels and positions, nothing without a key', async () => {
    expect(
      await new AddressSearchService(config(), asQuota).find('Wroclaw'),
    ).toEqual([]);
    answer(item('54-610', 'Graniczna 8, Wroclaw, Poland'), { address: {} });
    expect(await search.find('Graniczna 8/2, Wroclaw')).toEqual([
      { label: 'Graniczna 8, Wroclaw, Poland', at: [51.1, 16.9] },
    ]);
    expect(asked().get('q')).toBe('Graniczna 8/2, Wroclaw');
    expect(asked().get('in')).toMatch(/^countryCode:POL,DEU,/);
    expect(asked().get('in')).not.toContain('undefined');
  });

  it('offers every country that has the same digits, not the neighbours', async () => {
    answer(
      item('1000', 'Brussel'),
      item('LV-1000', 'Riga'),
      item('01000', 'France'),
    );
    expect((await search.find('1000')).map((f) => f.label)).toEqual([
      'Brussel',
      'Riga',
    ]);
  });

  it('asks only the country that was named', async () => {
    answer(item('55-040'));
    expect(await search.find('PL 55-040')).toHaveLength(1);
    expect(asked().get('qq')).toBe('postalCode=55-040');
    expect(asked().get('in')).toBe('countryCode:POL');
  });

  it('takes the area of an unknown British code, refuses a wrong Polish one', async () => {
    answer();
    answer(item('CT17'));
    expect(await search.find('CT17 9ZZ')).toHaveLength(1);
    expect(asked(1).get('q')).toBe('CT17');
    answer();
    answer(item('DE7 4'));
    expect(await search.find('DE74')).toEqual([]);
    answer(item('99-300'));
    expect(await search.find('99-999')).toEqual([]);
    expect(fetchMock).toHaveBeenCalledTimes(5);
  });
});

describe('readPostcode', () => {
  it.each([
    ['55-040', '55-040', 'PL'],
    ['PL 55-040', '55-040', 'PL'],
    ['DE 55116', '55116', 'DE'],
    ['d-55116', '55116', 'DE'],
    ['LT-02189', '02189', 'LT'],
    ['CZ 130 00', '130 00', 'CZ'],
    ['8011 PB', '8011 PB', 'NL'],
    ['NL 8011PB', '8011PB', 'NL'],
    ['4450-718', '4450-718', 'PT'],
    ['CT17 9TJ', 'CT17 9TJ', 'GB'],
    ['GB-CT17', 'CT17', 'GB'],
    ['E14 5AB', 'E14 5AB', 'GB'],
    ['D02 X285', 'D02 X285', 'IE'],
    ['DE74 2DL', 'DE74 2DL', 'GB'],
    ['DE74 2', 'DE74', 'GB'],
    ['55 040', '55-040', 'PL'],
    ['CZ25301', '253 01', 'CZ'],
    ['55116', '55116', null],
    ['1000', '1000', null],
  ])('reads %s', (text, code, country) =>
    expect(readPostcode(text)).toEqual({ code, country }),
  );

  it.each(['Wroclaw', 'Graniczna 8', '55-040 Kobierzyce', '12', 'RS 11000'])(
    'leaves %s to the address search',
    (text) => expect(readPostcode(text)).toBeNull(),
  );
});

describe('simplify', () => {
  it('keeps the ends and the bends, within the limit', () => {
    const line = Array.from(
      { length: 20_000 },
      (_, i): LatLng => [50 + Math.sin(i / 900) / 2, 5 + i / 2000],
    );
    const out = simplify(line, 1500);
    expect(out.length).toBeLessThanOrEqual(1500);
    expect(out.length).toBeGreaterThan(50);
    expect(out[0]).toEqual(line[0]);
    expect(out.at(-1)).toEqual(line.at(-1));
  });
});
