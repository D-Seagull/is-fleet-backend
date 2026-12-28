import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import type { PrismaService } from '../prisma/prisma.service';
import type { PushService } from '../push/push.service';
import { DriverLocationService } from './driver-location.service';
import { SendPositionDto } from './dto/driver-location.dto';

jest.mock('../push/push.service', () => ({ PushService: class {} }));

const DRIVER = {
  id: 'd1',
  firstName: 'Ivan',
  lastName: 'K',
  status: 'ONLINE',
  statusUntil: null,
};

const setup = ({
  driver = DRIVER,
  row = { allowed: 'ALWAYS' },
  truck = true,
}: {
  driver?: object | null;
  row?: object | null;
  truck?: boolean;
} = {}) => {
  const driverPosition = {
    findUnique: jest.fn().mockResolvedValue(row),
    update: jest.fn().mockResolvedValue({}),
    createMany: jest.fn().mockResolvedValue({}),
    updateMany: jest.fn().mockResolvedValue({}),
  };
  const trucks = {
    findFirst: jest
      .fn()
      .mockResolvedValue(truck ? { currentDriver: driver } : null),
  };
  const user = {
    findUnique: jest.fn().mockResolvedValue({ companyId: 'c1' }),
  };
  const push = {
    signal: jest.fn().mockResolvedValue(undefined),
    sendLocalizedToUsers: jest.fn().mockResolvedValue(undefined),
  };
  return {
    driverPosition,
    trucks,
    push,
    service: new DriverLocationService(
      { driverPosition, truck: trucks, user } as unknown as PrismaService,
      push as unknown as PushService,
    ),
  };
};

describe('DriverLocationService', () => {
  it("does not know another company's truck", async () => {
    const { service, trucks, push } = setup({ truck: false });
    await expect(service.ask('m', 't', 'AUTO')).rejects.toThrow(
      'errors.truckNotFound',
    );
    expect(trucks.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 't', companyId: 'c1' } }),
    );
    expect(push.signal).not.toHaveBeenCalled();
  });

  it('asks the phone silently and the driver with a notification', async () => {
    const { service, push, driverPosition } = setup();
    expect(await service.ask('m', 't', 'AUTO')).toMatchObject({ asked: true });
    expect(push.signal).toHaveBeenCalledWith('d1', 'position_request', {
      type: 'POSITION_REQUEST',
    });
    expect(push.sendLocalizedToUsers).not.toHaveBeenCalled();
    await service.ask('m', 't', 'DRIVER');
    expect(push.sendLocalizedToUsers).toHaveBeenCalledTimes(1);
    expect(driverPosition.update).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ askedById: 'm' }) as object,
      }),
    );
  });

  it('does not ask the same phone again at once', async () => {
    const { service, push } = setup();
    await service.ask('m', 't', 'AUTO');
    expect(await service.ask('m2', 't', 'AUTO')).toMatchObject({ asked: true });
    expect(push.signal).toHaveBeenCalledTimes(1);
  });

  it('leaves alone those who cannot answer or are on holiday', async () => {
    const holiday = { ...DRIVER, status: 'VACATION' };
    for (const s of [
      setup({ driver: null }),
      setup({ row: null }),
      setup({ row: { allowed: 'DENIED' } }),
      setup({ driver: holiday }),
    ]) {
      expect(await s.service.ask('m', 't', 'AUTO')).toMatchObject({
        asked: false,
      });
      expect(s.push.signal).not.toHaveBeenCalled();
    }
    // The holiday is over.
    const back = setup({ driver: { ...holiday, statusUntil: new Date(0) } });
    expect(await back.service.ask('m', 't', 'AUTO')).toMatchObject({
      asked: true,
    });
    // Without the permission the driver can still be asked to give it.
    const denied = setup({ row: { allowed: 'DENIED' } });
    expect(await denied.service.ask('m', 't', 'DRIVER')).toMatchObject({
      asked: true,
    });
  });

  it('never takes a time from the future and never replaces a newer one', async () => {
    const { service, driverPosition } = setup();
    const before = Date.now();
    await service.save('d1', {
      at: [51, 14],
      time: before + 9_000_000,
      source: 'STATUS',
    });
    const [{ where, data }] = driverPosition.updateMany.mock.calls[0] as [
      { where: { OR: unknown[] }; data: { takenAt: Date } },
    ];
    expect(data.takenAt.getTime()).toBeLessThanOrEqual(Date.now());
    expect(where.OR).toEqual([
      { takenAt: null },
      { takenAt: { lte: data.takenAt } },
    ]);
  });

  it('checks what the phone sends', () => {
    const ok = (v: object) =>
      !validateSync(plainToInstance(SendPositionDto, v)).length;
    const good = { at: [51, 14], time: 1, source: 'AUTO', accuracy: 12.5 };
    expect(ok(good)).toBe(true);
    expect(ok({ ...good, at: [151, 14] })).toBe(false);
    expect(ok({ ...good, source: 'X' })).toBe(false);
    expect(ok({ ...good, time: undefined })).toBe(false);
  });
});
