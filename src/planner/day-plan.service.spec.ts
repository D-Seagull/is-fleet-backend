import { Test } from '@nestjs/testing';
import {
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { DayPlanService } from './day-plan.service';
import { PrismaService } from 'src/prisma/prisma.service';

describe('DayPlanService', () => {
  let service: DayPlanService;
  let prisma: {
    user: Record<string, jest.Mock>;
    truck: Record<string, jest.Mock>;
    dayPlan: Record<string, jest.Mock>;
    savedParking: Record<string, jest.Mock>;
    alarm: Record<string, jest.Mock>;
    $transaction: jest.Mock;
  };

  const asRole = (role: string) =>
    prisma.user.findUnique.mockResolvedValue({ companyId: 'co', role });

  beforeEach(async () => {
    prisma = {
      user: { findUnique: jest.fn() },
      alarm: {
        deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
        create: jest.fn().mockResolvedValue({ id: 'new-alarm' }),
      },
      truck: {
        findFirst: jest.fn().mockResolvedValue({ managerId: 'other' }),
      },
      dayPlan: {
        findUnique: jest.fn(),
        upsert: jest.fn().mockResolvedValue({ id: 'p' }),
        update: jest.fn().mockResolvedValue({ id: 'p' }),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
        count: jest.fn().mockResolvedValue(0),
      },
      $transaction: jest.fn((ops: Promise<unknown>[]) => Promise.all(ops)),
      savedParking: {
        findMany: jest.fn().mockResolvedValue([]),
        upsert: jest.fn().mockResolvedValue({ id: 'k' }),
        deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
    };
    const moduleRef = await Test.createTestingModule({
      providers: [DayPlanService, { provide: PrismaService, useValue: prisma }],
    }).compile();
    service = moduleRef.get(DayPlanService);
  });

  const dto = { truckId: 't', date: '2026-12-20' };

  it('looks the truck up inside the caller company (from the DB)', async () => {
    asRole('ADMIN');
    await service.save('me', { ...dto, parkingName: '  Saverne ' });
    expect(prisma.truck.findFirst.mock.calls[0][0].where).toEqual({
      id: 't',
      companyId: 'co',
    });
    const arg = prisma.dayPlan.upsert.mock.calls[0][0];
    expect(arg.where).toEqual({
      truckId_date: { truckId: 't', date: '2026-12-20' },
    });
    expect(arg.create).toMatchObject({
      companyId: 'co',
      parkingName: 'Saverne',
      parkingAddress: null,
      parkingGuarded: false,
      createdById: 'me',
    });
    expect(arg.update).toMatchObject({ updatedById: 'me' });
  });

  it('keeps several parkings: the first filled one is the main one', async () => {
    asRole('ADMIN');
    await service.save('me', {
      ...dto,
      parkingName: ' ',
      parkingGuarded: true,
      moreParkings: [
        { name: ' Saverne ', guarded: true },
        { name: '', coords: '  ' },
        { coords: '48.7, 7.3' },
      ],
    });
    expect(prisma.dayPlan.upsert.mock.calls[0][0].update).toMatchObject({
      parkingName: 'Saverne',
      parkingGuarded: true,
      moreParkings: [
        { name: null, address: null, coords: '48.7, 7.3', guarded: false },
      ],
    });
  });

  it("refuses a manager planning another manager's truck, but lets them read it", async () => {
    asRole('MANAGER');
    await expect(service.save('me', dto)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    await expect(service.get('me', 't', '2026-12-20')).resolves.toBeUndefined();
    prisma.truck.findFirst.mockResolvedValue({ managerId: 'me' });
    await expect(service.save('me', dto)).resolves.toEqual({ id: 'p' });
  });

  it('deletes only an unsent draft, and only on a truck I may plan', async () => {
    asRole('MANAGER');
    await expect(
      service.removeDraft('me', 't', '2026-12-20'),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(prisma.dayPlan.deleteMany).not.toHaveBeenCalled();

    prisma.truck.findFirst.mockResolvedValue({ managerId: 'me' });
    await service.removeDraft('me', 't', '2026-12-20');
    expect(prisma.dayPlan.deleteMany.mock.calls[0][0].where).toMatchObject({
      truckId: 't',
      date: '2026-12-20',
      sentAt: null,
    });
    // A hand-made "Запланована" mark is emptied, not lost.
    expect(prisma.dayPlan.updateMany.mock.calls[0][0]).toMatchObject({
      where: { sentAt: null, scheduled: true },
      data: { info: null, parkingName: null, moreParkings: [] },
    });

    prisma.dayPlan.count.mockResolvedValue(1);
    await expect(
      service.removeDraft('me', 't', '2026-12-20'),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('lets a teamlead plan any truck of the company', async () => {
    asRole('TEAMLEAD');
    await expect(service.save('me', dto)).resolves.toEqual({ id: 'p' });
  });

  it('404s a truck of another company and a user without a company', async () => {
    asRole('MANAGER');
    prisma.truck.findFirst.mockResolvedValue(null);
    await expect(service.save('me', dto)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    prisma.user.findUnique.mockResolvedValue({
      companyId: null,
      role: 'MANAGER',
    });
    await expect(service.parkings('me')).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });

  it("replaces the plan's alarm on send, made by the server for the current driver", async () => {
    asRole('ADMIN');
    prisma.truck.findFirst.mockResolvedValue({
      managerId: 'x',
      currentDriverId: 'drv',
    });
    prisma.dayPlan.findUnique.mockResolvedValue({
      truckId: 't',
      alarmId: 'old',
    });
    await service.markSent('me', 'p', {
      alarmTime: '2026-12-21T06:00',
      alarmTitle: 'План',
    });
    expect(prisma.alarm.deleteMany.mock.calls[0][0].where).toEqual({
      id: 'old',
      companyId: 'co',
    });
    expect(prisma.alarm.create.mock.calls[0][0].data).toMatchObject({
      companyId: 'co',
      createdById: 'me',
      targetUserId: 'drv',
      title: 'План',
    });
    expect(prisma.dayPlan.update.mock.calls[0][0].data).toMatchObject({
      sentById: 'me',
      alarmId: 'new-alarm',
    });
  });

  it('sends without an alarm: the old one goes, none is made', async () => {
    asRole('ADMIN');
    prisma.truck.findFirst.mockResolvedValue({
      managerId: 'x',
      currentDriverId: 'drv',
    });
    prisma.dayPlan.findUnique.mockResolvedValue({
      truckId: 't',
      alarmId: 'old',
    });
    await service.markSent('me', 'p', {});
    expect(prisma.alarm.deleteMany).toHaveBeenCalled();
    expect(prisma.alarm.create).not.toHaveBeenCalled();
    expect(prisma.dayPlan.update.mock.calls[0][0].data.alarmId).toBeNull();
  });

  it('saves a parking by trimmed name and deletes only what the company added', async () => {
    asRole('MANAGER');
    prisma.savedParking.findMany.mockResolvedValue([]);
    await service.saveParking('me', {
      name: ' Saverne ',
      coords: '48.7, 7.3',
      guarded: true,
    });
    expect(prisma.savedParking.upsert.mock.calls[0][0].where).toEqual({
      companyId_name: { companyId: 'co', name: 'Saverne' },
    });
    await service.removeParking('me', 'k');
    expect(prisma.savedParking.deleteMany.mock.calls[0][0].where).toEqual({
      id: 'k',
      companyId: 'co',
    });
    prisma.savedParking.deleteMany.mockResolvedValue({ count: 0 });
    await expect(service.removeParking('me', 'x')).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('shows the parkings of all companies, not whose they are', async () => {
    asRole('MANAGER');
    prisma.savedParking.findMany.mockResolvedValue([
      { id: 'a', companyId: 'co' },
      { id: 'b', companyId: 'other' },
      { id: 'c', companyId: null },
    ]);
    expect(await service.parkings('me')).toEqual([
      { id: 'a', canDelete: true },
      { id: 'b', canDelete: false },
      { id: 'c', canDelete: false },
    ]);
    asRole('ADMIN');
    expect((await service.parkings('me')).every((p) => p.canDelete)).toBe(true);
    await service.removeParking('me', 'b');
    expect(prisma.savedParking.deleteMany.mock.calls[0][0].where).toEqual({
      id: 'b',
    });
  });

  it("takes another company's parking on the same spot instead of a second one", async () => {
    asRole('MANAGER');
    const theirs = {
      id: 'b',
      name: 'TIR',
      kind: 'PARKING',
      coords: '48.7, 7.3',
    };
    prisma.savedParking.findMany.mockResolvedValue([theirs]);
    expect(
      await service.saveParking('me', {
        name: 'Saverne',
        coords: '48.7001, 7.3',
      }),
    ).toEqual(theirs);
    expect(prisma.savedParking.upsert).not.toHaveBeenCalled();
  });

  it('puts a truck in "Запланована" by hand and takes it out of every plan from today on', async () => {
    asRole('TEAMLEAD');
    await service.setScheduled('me', 't', '2026-12-20', true);
    const up = prisma.dayPlan.upsert.mock.calls[0][0];
    expect(up.where).toEqual({
      truckId_date: { truckId: 't', date: '2026-12-20' },
    });
    expect(up.create).toMatchObject({
      scheduled: true,
      companyId: 'co',
      createdById: 'me',
    });
    await service.setScheduled('me', 't', '2026-12-20', false);
    expect(prisma.dayPlan.updateMany.mock.calls[0][0]).toEqual({
      where: { truckId: 't', date: { gte: '2026-12-20' } },
      data: { scheduled: false, updatedById: 'me' },
    });
  });

  it("a manager can't schedule another manager's truck", async () => {
    asRole('MANAGER');
    await expect(
      service.setScheduled('me', 't', '2026-12-20', true),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });
});
