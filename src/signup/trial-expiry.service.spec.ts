// expo-server-sdk is ESM-only and gets pulled in transitively via the
// messages gateway → PushService chain. Stub it.
jest.mock('expo-server-sdk', () => ({ Expo: class {} }));

import { TrialExpiryService } from './trial-expiry.service';

describe('TrialExpiryService', () => {
  const now = new Date('2027-01-24T12:00:00Z');
  let findMany: jest.Mock;
  let updateMany: jest.Mock;
  let emit: jest.Mock;
  let to: jest.Mock;
  let service: TrialExpiryService;

  beforeEach(() => {
    findMany = jest.fn().mockResolvedValue([{ id: 'c1' }]);
    updateMany = jest.fn().mockResolvedValue({ count: 1 });
    emit = jest.fn();
    to = jest.fn().mockReturnValue({ emit });
    service = new TrialExpiryService(
      { company: { findMany, updateMany } } as never,
      { server: { to } } as never,
    );
  });

  it('looks only at active TRIAL companies that ended in the last 3 days', async () => {
    await service.lockExpired(now);
    expect(findMany.mock.calls[0][0].where).toEqual({
      billingStatus: 'TRIAL',
      isActive: true,
      pilotEndsAt: { gte: new Date('2027-01-21T12:00:00Z'), lte: now },
      users: { some: {} },
    });
  });

  it('locks the company and tells its live sessions', async () => {
    await expect(service.lockExpired(now)).resolves.toBe(1);
    expect(updateMany.mock.calls[0][0].data).toEqual({
      isActive: false,
      billingStatus: 'DEACTIVATED',
    });
    expect(to).toHaveBeenCalledWith('company-c1');
    expect(emit).toHaveBeenCalledWith('companyStatusChanged', {
      companyId: 'c1',
      isActive: false,
    });
  });

  it('leaves a company the admin changed in the meantime', async () => {
    updateMany.mockResolvedValue({ count: 0 });
    await expect(service.lockExpired(now)).resolves.toBe(0);
    expect(emit).not.toHaveBeenCalled();
  });

  it('goes on with the rest when one company fails', async () => {
    findMany.mockResolvedValue([{ id: 'c1' }, { id: 'c2' }]);
    updateMany.mockRejectedValueOnce(new Error('db'));
    await expect(service.lockExpired(now)).resolves.toBe(1);
    expect(to).toHaveBeenCalledWith('company-c2');
  });
});
