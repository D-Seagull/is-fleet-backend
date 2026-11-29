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
});
