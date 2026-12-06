import { AppSettingsService } from './app-settings.service';

function make(rows: { key: string; value: string }[] = []) {
  const prisma = {
    appSetting: {
      findMany: jest.fn().mockImplementation(() => Promise.resolve(rows)),
      upsert: jest.fn().mockImplementation(({ create }) => {
        rows = [create];
        return Promise.resolve(create);
      }),
    },
  };
  const gateway = { broadcast: jest.fn() };
  const service = new AppSettingsService(prisma as never, gateway as never);
  return { service, prisma, gateway };
}

describe('AppSettingsService', () => {
  it('defaults to the standard logo with no rows', async () => {
    const { service } = make();
    await expect(service.get()).resolves.toEqual({ logoTheme: 'standard' });
  });

  it('ignores an unknown stored value', async () => {
    const { service } = make([{ key: 'logoTheme', value: 'easter' }]);
    await expect(service.get()).resolves.toEqual({ logoTheme: 'standard' });
  });

  it('caches reads', async () => {
    const { service, prisma } = make();
    await service.get();
    await service.get();
    expect(prisma.appSetting.findMany).toHaveBeenCalledTimes(1);
  });

  it('saves, drops the cache and broadcasts', async () => {
    const { service, gateway } = make();
    await service.get();
    const out = await service.update({ logoTheme: 'christmas' });
    expect(out).toEqual({ logoTheme: 'christmas' });
    expect(gateway.broadcast).toHaveBeenCalledWith({ logoTheme: 'christmas' });
    await expect(service.get()).resolves.toEqual({ logoTheme: 'christmas' });
  });

  describe('landing revalidate', () => {
    const env = { ...process.env };
    const realFetch = global.fetch;
    const flush = () => new Promise((r) => setImmediate(r));
    let fetchMock: jest.Mock;

    beforeEach(() => {
      fetchMock = jest.fn();
      global.fetch = fetchMock as never;
      process.env.LANDING_REVALIDATE_URL = 'https://landing.test/api/revalidate';
      process.env.LANDING_REVALIDATE_SECRET = 's3cret';
    });
    afterEach(() => {
      process.env = { ...env };
      global.fetch = realFetch;
    });

    it('calls the landing after a PATCH', async () => {
      fetchMock.mockResolvedValue({ ok: true, status: 200 });
      const { service } = make();
      await service.update({ logoTheme: 'christmas' });
      await flush();
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [url, init] = fetchMock.mock.calls[0];
      expect(url).toBe('https://landing.test/api/revalidate');
      expect(init.method).toBe('POST');
      expect(init.headers).toEqual({ Authorization: 'Bearer s3cret' });
    });

    it('a landing that is down does not break the PATCH', async () => {
      fetchMock.mockRejectedValue(new Error('ECONNREFUSED'));
      const { service, gateway } = make();
      await expect(service.update({ logoTheme: 'christmas' })).resolves.toEqual({
        logoTheme: 'christmas',
      });
      await flush();
      expect(gateway.broadcast).toHaveBeenCalled();
      await expect(service.revalidateLanding()).resolves.toBeUndefined();
    });

    it('a non-2xx answer is only logged', async () => {
      fetchMock.mockResolvedValue({ ok: false, status: 401 });
      const { service } = make();
      await expect(service.revalidateLanding()).resolves.toBeUndefined();
    });

    it('makes no call when the env vars are unset', async () => {
      delete process.env.LANDING_REVALIDATE_URL;
      delete process.env.LANDING_REVALIDATE_SECRET;
      const { service } = make();
      await service.update({ logoTheme: 'standard' });
      await flush();
      expect(fetchMock).not.toHaveBeenCalled();
    });
  });
});
