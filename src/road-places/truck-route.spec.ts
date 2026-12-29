import type { ConfigService } from '@nestjs/config';
import { AddressSearchService } from './address-search.service';
import { readPostcode } from './postcode';
import { simplify, type LatLng } from './geo';
import { TruckRouteService } from './truck-route.service';

const service = (key?: string) =>
  new TruckRouteService({ get: () => key } as unknown as ConfigService);
const STOPS: LatLng[] = [
  [52.41, 16.93],
  [52.37, 9.73],
];

describe('TruckRouteService', () => {
  const fetchMock = jest.spyOn(global, 'fetch');
  afterEach(() => fetchMock.mockReset());
  afterAll(() => fetchMock.mockRestore());

  it('asks nobody without a key', async () => {
    expect(await service().route(STOPS)).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('asks for a truck and joins the legs', async () => {
    const leg = (...p: LatLng[]) => ({
      summary: { lengthInMeters: 256_200, travelTimeInSeconds: 11_400 },
      points: p.map(([latitude, longitude]) => ({ latitude, longitude })),
    });
    fetchMock.mockResolvedValue(
      Response.json({
        routes: [
          {
            summary: { lengthInMeters: 512_400, travelTimeInSeconds: 22_800 },
            legs: [leg(STOPS[0], [52, 13]), leg([52, 13], STOPS[1])],
          },
        ],
      }),
    );
    const got = await service('k').route(STOPS);
    expect(got).toMatchObject({
      km: 512,
      minutes: 380,
      legs: [
        { km: 256, minutes: 190 },
        { km: 256, minutes: 190 },
      ],
    });
    expect(got?.line[0]).toEqual(STOPS[0]);
    expect(got?.line.at(-1)).toEqual(STOPS[1]);
    const url = new URL(fetchMock.mock.calls[0][0] as string);
    expect(url.pathname).toContain('52.41,16.93:52.37,9.73');
    expect(url.searchParams.get('travelMode')).toBe('truck');
    expect(url.searchParams.get('vehicleHeight')).toBe('4');
    expect(url.searchParams.get('vehicleWeight')).toBe('40000');
    expect(url.searchParams.has('avoid')).toBe(false);
  });

  it("asks with the truck's own size and roads to avoid", async () => {
    fetchMock.mockResolvedValue(Response.json({ routes: [] }));
    await service('k').route(STOPS, {
      height: 2.8,
      weight: 7.49,
      avoidFerries: true,
    });
    const { searchParams } = new URL(fetchMock.mock.calls[0][0] as string);
    expect(searchParams.get('vehicleHeight')).toBe('2.8');
    expect(searchParams.get('vehicleWeight')).toBe('7490');
    expect(searchParams.getAll('avoid')).toEqual(['ferries']);
  });

  it('asks again when too many came at once, but not for ever', async () => {
    jest.useFakeTimers({ doNotFake: ['performance'] });
    fetchMock.mockImplementation(() =>
      Promise.resolve(new Response('', { status: 429 })),
    );
    const got = service('k').route(STOPS);
    await jest.advanceTimersByTimeAsync(10_000);
    expect(await got).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(3);
    jest.useRealTimers();
  });

  it('gives up quietly when TomTom refuses or is down', async () => {
    fetchMock.mockResolvedValueOnce(new Response('', { status: 403 }));
    expect(await service('k').route(STOPS)).toBeNull();
    fetchMock.mockRejectedValueOnce(new Error('down'));
    expect(await service('k').route(STOPS)).toBeNull();
  });
});

describe('AddressSearchService', () => {
  const search = (key?: string) =>
    new AddressSearchService({ get: () => key } as unknown as ConfigService);

  it('gives labels and positions, nothing without a key', async () => {
    expect(await search().find('Wroclaw')).toEqual([]);
    const fetchMock = jest.spyOn(global, 'fetch').mockResolvedValue(
      Response.json({
        results: [
          {
            address: { freeformAddress: 'Graniczna 8, Wroclaw', country: 'PL' },
            position: { lat: 51.1, lon: 16.9 },
          },
          { address: {} },
        ],
      }),
    );
    expect(await search('k').find('Graniczna 8/2, Wroclaw')).toEqual([
      { label: 'Graniczna 8, Wroclaw, PL', at: [51.1, 16.9] },
    ]);
    expect(fetchMock.mock.calls[0][0]).toContain(
      '/geocode/Graniczna%208%2C%20Wroclaw.json',
    );
    fetchMock.mockRestore();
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

describe('postcode search', () => {
  const search = new AddressSearchService({
    get: () => 'k',
  } as unknown as ConfigService);
  const area = (postalCode: string, country: string) => ({
    address: { freeformAddress: postalCode, country, postalCode },
    position: { lat: 50, lon: 8 },
  });
  let fetchMock: jest.SpyInstance;
  const answer = (...results: unknown[]) =>
    (fetchMock = jest
      .spyOn(global, 'fetch')
      .mockResolvedValue(Response.json({ results })));
  afterEach(() => fetchMock.mockRestore());

  it('offers every country that has the same digits, not the neighbours', async () => {
    answer(area('1000', 'BE'), area('LV-1000', 'LV'), area('1001', 'PT'));
    expect((await search.find('1000')).map((f) => f.label)).toEqual([
      '1000, BE',
      'LV-1000, LV',
    ]);
    expect(fetchMock.mock.calls[0][0]).toContain(
      'entityTypeSet=PostalCodeArea',
    );
  });

  it('asks only the country that was named', async () => {
    answer(area('55-040', 'PL'));
    expect(await search.find('PL 55-040')).toHaveLength(1);
    expect(fetchMock.mock.calls[0][0]).toContain(
      '/55-040.json?limit=1&countrySet=PL&',
    );
  });

  it('takes the area of a full British code, refuses a wrong Polish one', async () => {
    answer(area('CT17', 'GB'));
    expect(await search.find('CT17 9TJ')).toHaveLength(1);
    fetchMock.mockRestore();
    answer(area('99-300', 'PL'));
    expect(await search.find('99-999')).toEqual([]);
  });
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
