import { TripFinanceService } from './trip-finance.service';
import { Prisma } from '@prisma/client';

jest.mock('../common/utils/access', () => ({
  assertTripAccess: jest.fn().mockResolvedValue(undefined),
}));

describe('TripFinanceService — sale price', () => {
  const row = {
    freightRate: new Prisma.Decimal(1000),
    currency: 'EUR',
    loadedKm: null,
    emptyKm: null,
    tolls: null,
    salePrice: new Prisma.Decimal(1250.5),
    updatedAt: new Date('2026-12-20T10:00:00Z'),
  };
  const prisma = {
    tripFinance: { upsert: jest.fn().mockResolvedValue(row) },
  };
  const service = new TripFinanceService(prisma as never);
  const me = { id: 'm', role: 'MANAGER', companyId: 'co' } as never;

  beforeEach(() => prisma.tripFinance.upsert.mockClear());

  it('saves the sale price and returns it as a number', async () => {
    const res = await service.put('t', me, {
      freightRate: 1000,
      salePrice: 1250.5,
    });
    expect(prisma.tripFinance.upsert.mock.calls[0][0].update).toMatchObject({
      salePrice: 1250.5,
    });
    expect(res.salePrice).toBe(1250.5);
  });

  it('keeps the sale price when a client leaves it out (older apps)', async () => {
    await service.put('t', me, { freightRate: 1000 });
    expect(
      prisma.tripFinance.upsert.mock.calls[0][0].update,
    ).not.toHaveProperty('salePrice');
  });

  it('clears it on an explicit null', async () => {
    await service.put('t', me, { salePrice: null });
    expect(prisma.tripFinance.upsert.mock.calls[0][0].update).toMatchObject({
      salePrice: null,
    });
  });
});
