import { NotFoundException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { SatelliteService } from './satellite.service';

const service = (key?: string) =>
  new SatelliteService({ get: () => key } as unknown as ConfigService);

describe('SatelliteService', () => {
  const fetchMock = jest.spyOn(global, 'fetch');
  afterEach(() => fetchMock.mockReset());
  afterAll(() => fetchMock.mockRestore());

  it.each([
    [20, 0, 0],
    [-1, 0, 0],
    [3, 8, 0],
    [3, 0, -1],
  ])('asks nobody for a tile that cannot exist: %d/%d/%d', async (z, x, y) => {
    await expect(service('k').tile(z, x, y)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('is off without a key', async () => {
    await expect(service().tile(1, 0, 0)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('passes the picture and how long to keep it', async () => {
    fetchMock.mockResolvedValue(
      new Response('jpg', {
        headers: { 'cache-control': 'private,max-age=5' },
      }),
    );
    const got = await service('k').tile(1, 1, 0);
    expect(got.image.toString()).toBe('jpg');
    expect(got.cache).toBe('private,max-age=5');
  });
});
