import { NotFoundException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { HereMapService } from './here-map.service';
import type { HereQuotaService } from './here-quota.service';

const quota = { take: jest.fn() };
const service = (key?: string) =>
  new HereMapService(
    { get: () => key } as unknown as ConfigService,
    quota as unknown as HereQuotaService,
  );

/** The check runs on its own. */
const settled = () => new Promise((done) => setTimeout(done, 5));

describe('HereMapService', () => {
  const fetchMock = jest.spyOn(global, 'fetch');
  beforeEach(() => {
    quota.take.mockReset().mockResolvedValue(true);
  });
  afterEach(() => fetchMock.mockReset());
  afterAll(() => fetchMock.mockRestore());

  it('is off without a key', () => {
    expect(service().available()).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('asks HERE once in a while, not for every map', async () => {
    fetchMock.mockResolvedValue(new Response('png'));
    const s = service('k');
    expect(s.available()).toBe(true);
    await settled();
    expect(s.available()).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('is off when HERE refuses the key', async () => {
    fetchMock.mockResolvedValue(new Response('', { status: 401 }));
    const s = service('k');
    s.available();
    await settled();
    expect(s.available()).toBe(false);
  });

  it('never asks HERE past our limit', async () => {
    quota.take.mockResolvedValue(false);
    const s = service('k');
    s.available();
    await settled();
    expect(s.available()).toBe(false);
    await expect(s.tile('satellite', 3, 2, 1)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('passes the picture with its type', async () => {
    fetchMock.mockResolvedValue(
      new Response('png', { headers: { 'content-type': 'image/png' } }),
    );
    const got = await service('k').tile('truck', 1, 1, 0);
    expect(got.image.toString()).toBe('png');
    expect(got.type).toBe('image/png');
  });

  it('adds the signs only when asked', async () => {
    fetchMock.mockImplementation(() => Promise.resolve(new Response('png')));
    const s = service('k');
    await s.tile('night', 1, 1, 0);
    await s.tile('night', 1, 1, 0, { signs: true, sharp: true });
    const [plain, full] = fetchMock.mock.calls.map(
      ([url]) => new URL(url as string).searchParams,
    );
    expect(plain.has('features')).toBe(false);
    expect(plain.get('scale')).toBe('1');
    expect(full.get('features')).toMatch(/^vehicle_restrictions/);
    expect(full.get('scale')).toBe('2');
  });

  it('counts traffic apart and does not renew it each minute', async () => {
    fetchMock.mockResolvedValue(
      new Response('png', { headers: { 'cache-control': 'max-age=60' } }),
    );
    const got = await service('k').tile('traffic', 1, 1, 0, { signs: true });
    expect(got.cache).toBe('private, max-age=300');
    expect(quota.take).toHaveBeenCalledWith('here-traffic');
    expect(fetchMock.mock.calls[0][0]).toContain('/flow/mc/1/1/0/png8?size=');
  });

  it('gives nothing when HERE fails: the site has a free map', async () => {
    fetchMock.mockResolvedValue(new Response('', { status: 500 }));
    await expect(service('k').tile('truck', 1, 0, 0)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it.each([
    [21, 0, 0],
    [3, 8, 0],
    [3, 0, -1],
  ])('asks nobody for a tile that cannot exist: %d/%d/%d', async (z, x, y) => {
    await expect(service('k').tile('truck', z, x, y)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
