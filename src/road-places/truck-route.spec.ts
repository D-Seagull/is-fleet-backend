import type { ConfigService } from '@nestjs/config';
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
    expect(got).toMatchObject({ km: 512, minutes: 380 });
    expect(got?.line[0]).toEqual(STOPS[0]);
    expect(got?.line.at(-1)).toEqual(STOPS[1]);
    const url = new URL(fetchMock.mock.calls[0][0] as string);
    expect(url.pathname).toContain('52.41,16.93:52.37,9.73');
    expect(url.searchParams.get('travelMode')).toBe('truck');
    expect(url.searchParams.get('vehicleHeight')).toBe('4.0');
  });

  it('gives up quietly when TomTom refuses or is down', async () => {
    fetchMock.mockResolvedValueOnce(new Response('', { status: 403 }));
    expect(await service('k').route(STOPS)).toBeNull();
    fetchMock.mockRejectedValueOnce(new Error('down'));
    expect(await service('k').route(STOPS)).toBeNull();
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
