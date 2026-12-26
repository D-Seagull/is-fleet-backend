import type { ConfigService } from '@nestjs/config';
import { AddressSearchService } from './address-search.service';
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
      '/geocode/Graniczna%208%202%2C%20Wroclaw.json',
    );
    fetchMock.mockRestore();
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
