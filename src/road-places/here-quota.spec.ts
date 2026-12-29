import type { ConfigService } from '@nestjs/config';
import type { PrismaService } from '../prisma/prisma.service';
import { HereQuotaService } from './here-quota.service';

const db = { $executeRaw: jest.fn() };
const quota = (limit?: string) =>
  new HereQuotaService(
    { get: () => limit } as unknown as ConfigService,
    db as unknown as PrismaService,
  );

describe('HereQuotaService', () => {
  beforeEach(() => db.$executeRaw.mockReset().mockResolvedValue(1));
  afterEach(() => jest.useRealTimers());

  it('books by the batch, also for many tiles at once', async () => {
    const q = quota('1000');
    const got = await Promise.all(
      Array.from({ length: 51 }, () => q.take('here')),
    );
    expect(got.every(Boolean)).toBe(true);
    expect(db.$executeRaw).toHaveBeenCalledTimes(2);
  });

  it('says no when the month is used up, without asking for each tile', async () => {
    db.$executeRaw.mockResolvedValue(0);
    const q = quota('1000');
    expect(await q.take('here')).toBe(false);
    expect(await q.take('here')).toBe(false);
    expect(db.$executeRaw).toHaveBeenCalledTimes(1);
  });

  it('says no when it cannot count', async () => {
    db.$executeRaw.mockRejectedValue(new Error('db'));
    expect(await quota('1000').take('here')).toBe(false);
  });

  it.each(['0', 'abc', '-5'])('says no to the limit "%s"', async (limit) => {
    expect(await quota(limit).take('here')).toBe(false);
    expect(db.$executeRaw).not.toHaveBeenCalled();
  });

  it('counts pictures and traffic apart', async () => {
    const q = quota('1000');
    await q.take('here');
    await q.take('here-traffic');
    expect(db.$executeRaw).toHaveBeenCalledTimes(2);
  });

  it('starts again in a new month', async () => {
    jest.useFakeTimers({ now: new Date('2027-01-31T23:59:50Z') });
    db.$executeRaw.mockResolvedValueOnce(0);
    const q = quota('1000');
    expect(await q.take('here')).toBe(false);
    jest.setSystemTime(new Date('2027-02-01T00:00:01Z'));
    expect(await q.take('here')).toBe(true);
  });
});
