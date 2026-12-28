import { NotFoundException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PlannerService } from './planner.service';
import { PrismaService } from 'src/prisma/prisma.service';

const sqlText = (call: unknown[]) => {
  const q = call[0] as { strings?: string[]; sql?: string };
  return (q.strings ?? [q.sql ?? '']).join('?');
};

describe('PlannerService.board', () => {
  let service: PlannerService;
  let prisma: {
    user: Record<string, jest.Mock>;
    truck: Record<string, jest.Mock>;
    trip: Record<string, jest.Mock>;
    dayPlan: Record<string, jest.Mock>;
    boardPin: Record<string, jest.Mock>;
    truckMemo: Record<string, jest.Mock>;
    $queryRaw: jest.Mock;
  };

  const driver = (id: string) => ({
    id,
    firstName: 'D',
    lastName: id,
    avatar: null,
    status: 'ONLINE',
    statusUntil: null,
    lastSeenAt: null,
  });
  const trip = (
    id: string,
    status: string,
    at: number,
    stops: unknown[] = [],
  ) => ({
    id,
    title: `T ${id}`,
    status,
    orderNumber: null,
    createdAt: new Date(at),
    stops,
  });

  beforeEach(async () => {
    prisma = {
      user: {
        findUnique: jest
          .fn()
          .mockResolvedValue({ companyId: 'co', timezone: 'Europe/Warsaw' }),
        findMany: jest.fn().mockResolvedValue([]),
      },
      truck: { findMany: jest.fn().mockResolvedValue([]) },
      trip: { findFirst: jest.fn().mockResolvedValue(null) },
      dayPlan: { findMany: jest.fn().mockResolvedValue([]) },
      truckMemo: {
        findMany: jest.fn().mockResolvedValue([]),
        upsert: jest.fn().mockResolvedValue({}),
        deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      boardPin: { findMany: jest.fn().mockResolvedValue([]) },
      $queryRaw: jest.fn().mockResolvedValue([]),
    };
    const moduleRef = await Test.createTestingModule({
      providers: [PlannerService, { provide: PrismaService, useValue: prisma }],
    }).compile();
    service = moduleRef.get(PlannerService);
  });

  it('takes the company from the DB, not the request, and scopes "my" to the caller', async () => {
    await service.board('me', 'my');
    const where = prisma.truck.findMany.mock.calls[0][0].where;
    expect(where).toEqual({ companyId: 'co', isActive: true, managerId: 'me' });
  });

  it('"all" lists every active truck of the company', async () => {
    await service.board('me', 'all');
    const where = prisma.truck.findMany.mock.calls[0][0].where;
    expect(where).toEqual({ companyId: 'co', isActive: true });
  });

  it('"team" is mine plus my managers\' trucks; a manager only narrows it', async () => {
    await service.board('me', 'team', 'm1');
    const where = prisma.truck.findMany.mock.calls[0][0].where;
    expect(where).toEqual({
      companyId: 'co',
      isActive: true,
      OR: [{ managerId: 'me' }, { manager: { teamleadId: 'me' } }],
      AND: { managerId: 'm1' },
    });
  });

  it("carries the caller's own card places", async () => {
    prisma.truck.findMany.mockResolvedValue([
      {
        id: 'a',
        plate: 'A',
        status: 'AVAILABLE',
        manager: null,
        currentDriver: null,
        trips: [],
      },
    ]);
    prisma.boardPin.findMany.mockResolvedValue([
      { truckId: 'a', column: 'FREE', position: 3 },
    ]);
    const res = await service.board('me', 'all');
    expect(prisma.boardPin.findMany.mock.calls[0][0].where).toEqual({
      userId: 'me',
    });
    expect(res.trucks[0].pin).toEqual({ column: 'FREE', position: 3 });
  });

  it('returns nothing for a user without a company', async () => {
    prisma.user.findUnique.mockResolvedValue({
      companyId: null,
      timezone: null,
    });
    const res = await service.board('admin', 'all');
    expect(res.trucks).toEqual([]);
    expect(prisma.truck.findMany).not.toHaveBeenCalled();
  });

  it('puts each truck in the column of its current trip and counts the queue', async () => {
    prisma.truck.findMany.mockResolvedValue([
      {
        id: 'free',
        plate: 'A',
        manager: null,
        currentDriver: driver('d1'),
        trips: [],
      },
      {
        id: 'busy',
        plate: 'B',
        manager: null,
        currentDriver: driver('d2'),
        trips: [trip('next', 'ASSIGNED', 3000), trip('road', 'LOADED', 1000)],
      },
    ]);
    const res = await service.board('me', 'my');
    const free = res.trucks.find((t) => t.id === 'free')!;
    const busy = res.trucks.find((t) => t.id === 'busy')!;
    expect(free.column).toBe('FREE');
    expect(free.trip).toBeNull();
    expect(busy.column).toBe('UNLOADING');
    expect(busy.trip.id).toBe('road');
    expect(busy.queued).toBe(1);
  });

  it('puts a truck in "Запланована" by its sent plan or a hand mark, and out when dragged out', async () => {
    const truck = (id: string) => ({
      id,
      plate: id,
      manager: null,
      currentDriver: driver(`d-${id}`),
      trips: [],
    });
    prisma.truck.findMany.mockResolvedValue(
      ['sent', 'pinned', 'out', 'draft', 'none'].map(truck),
    );
    const today = new Date().toISOString().slice(0, 10);
    prisma.dayPlan.findMany.mockResolvedValue([
      { truckId: 'sent', date: today, sentAt: new Date(), scheduled: null },
      { truckId: 'pinned', date: today, sentAt: null, scheduled: true },
      { truckId: 'out', date: today, sentAt: new Date(), scheduled: false },
      { truckId: 'draft', date: today, sentAt: null, scheduled: null },
    ]);
    const res = await service.board('me', 'my');
    const by = Object.fromEntries(res.trucks.map((t) => [t.id, t.scheduled]));
    expect(by).toEqual({
      sent: true,
      pinned: true,
      out: false,
      draft: false,
      none: false,
    });
    expect(prisma.dayPlan.findMany.mock.calls[0][0].where).toMatchObject({
      companyId: 'co',
      date: { gte: expect.any(String) },
    });
  });

  it('reads trip messages only from sessions the caller manages', async () => {
    prisma.truck.findMany.mockResolvedValue([
      {
        id: 'busy',
        plate: 'B',
        manager: null,
        currentDriver: driver('d2'),
        trips: [trip('road', 'ON_WAY', 1000)],
      },
    ]);
    prisma.$queryRaw.mockResolvedValue([
      {
        key: 'road',
        content: 'Hi',
        kind: 'text',
        senderId: 'd2',
        createdAt: new Date('2026-12-19T10:00:00Z'),
      },
    ]);
    prisma.user.findMany.mockResolvedValue([
      { id: 'd2', firstName: 'Ivan', lastName: 'K' },
    ]);
    const res = await service.board('me', 'my');
    const sqls = prisma.$queryRaw.mock.calls.map(sqlText);
    const tripSql = sqls.find((s) => s.includes('"TripChatSession"'))!;
    expect(tripSql).toContain('s."managerId" =');
    expect(tripSql).toContain('"isSystem" = false');
    expect(res.trucks[0].lastMessage).toMatchObject({
      content: 'Hi',
      senderName: 'Ivan K',
      mine: false,
    });
  });

  it('shows an idle truck the DM between the caller and its driver', async () => {
    prisma.truck.findMany.mockResolvedValue([
      {
        id: 'free',
        plate: 'A',
        manager: null,
        currentDriver: driver('d1'),
        trips: [],
      },
    ]);
    prisma.$queryRaw.mockImplementation((q: unknown) => {
      const s = sqlText([q]);
      if (s.includes('"DirectMessage"')) {
        return Promise.resolve([
          {
            key: 'd1',
            content: 'Free now',
            kind: 'text',
            senderId: 'me',
            createdAt: new Date(),
          },
        ]);
      }
      return Promise.resolve([]);
    });
    const res = await service.board('me', 'my');
    expect(res.trucks[0].lastMessage).toMatchObject({
      content: 'Free now',
      mine: true,
    });
  });

  it('gives a trip status history only inside the caller company, with actor names', async () => {
    await expect(service.tripHistory('me', 't')).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(prisma.trip.findFirst.mock.calls[0][0].where).toEqual({
      id: 't',
      companyId: 'co',
    });

    prisma.trip.findFirst.mockResolvedValue({
      createdAt: new Date('2026-12-20T08:00:00Z'),
      statusEvents: [
        {
          fromStatus: 'ASSIGNED',
          toStatus: 'ON_WAY',
          actorId: 'd',
          actorRole: 'DRIVER',
          createdAt: new Date('2026-12-20T09:00:00Z'),
        },
        {
          fromStatus: 'ON_WAY',
          toStatus: 'DELIVERED',
          actorId: null,
          actorRole: null,
          createdAt: new Date('2026-12-20T10:00:00Z'),
        },
      ],
    });
    prisma.user.findMany.mockResolvedValue([
      { id: 'd', firstName: 'Kar', lastName: 'Ol' },
    ]);
    const res = await service.tripHistory('me', 't');
    expect(res.events).toEqual([
      {
        from: 'ASSIGNED',
        to: 'ON_WAY',
        at: '2026-12-20T09:00:00.000Z',
        actorName: 'Kar Ol',
        actorRole: 'DRIVER',
      },
      {
        from: 'ON_WAY',
        to: 'DELIVERED',
        at: '2026-12-20T10:00:00.000Z',
        actorName: null,
        actorRole: null,
      },
    ]);
  });

  it('says at which place an "on site" event was, when it is known', async () => {
    const at = new Date('2026-12-20T09:00:00Z');
    const event = (toStatus: string, atUnloading = false) => ({
      fromStatus: 'ON_WAY',
      toStatus,
      atUnloading,
      actorId: null,
      actorRole: null,
      createdAt: at,
    });
    prisma.trip.findFirst.mockResolvedValue({
      createdAt: at,
      status: 'ON_SITE',
      atUnloading: false,
      statusEvents: [
        event('ON_SITE'), // older than the mark: not known
        event('LOADED'),
        event('ON_SITE', true),
        event('ON_SITE'), // the trip itself: at loading again
      ],
    });
    const res = await service.tripHistory('me', 't');
    expect(res.events.map((e) => e.atUnloading)).toEqual([
      undefined,
      undefined,
      true,
      false,
    ]);
  });

  it('marks a truck in repair on the board', async () => {
    prisma.truck.findMany.mockResolvedValue([
      {
        id: 'r',
        plate: 'R',
        status: 'REPAIR',
        manager: null,
        currentDriver: null,
        trips: [],
      },
      {
        id: 'a',
        plate: 'A',
        status: 'AVAILABLE',
        manager: null,
        currentDriver: null,
        trips: [],
      },
    ]);
    const res = await service.board('me', 'my');
    expect(res.trucks.map((t) => [t.id, t.repair])).toEqual([
      ['r', true],
      ['a', false],
    ]);
  });
});

describe('PlannerService.calendar', () => {
  let service: PlannerService;
  let prisma: {
    user: Record<string, jest.Mock>;
    trip: Record<string, jest.Mock>;
    tripStop: Record<string, jest.Mock>;
    dayPlan: Record<string, jest.Mock>;
    truckMemo: Record<string, jest.Mock>;
  };
  const trip = (
    id: string,
    truckId: string,
    status: string,
    at: number,
    lastPhase?: string,
  ) => ({
    id,
    truckId,
    title: `T ${id}`,
    status,
    orderNumber: null,
    createdAt: new Date(at),
    stops: [],
    statusEvents: lastPhase ? [{ toStatus: lastPhase }] : [],
  });

  beforeEach(async () => {
    prisma = {
      user: {
        findUnique: jest.fn().mockResolvedValue({ companyId: 'co' }),
      },
      trip: { findMany: jest.fn().mockResolvedValue([]) },
      tripStop: { findFirst: jest.fn().mockResolvedValue(null) },
      dayPlan: { findMany: jest.fn().mockResolvedValue([]) },
      truckMemo: { findMany: jest.fn().mockResolvedValue([]) },
    };
    const moduleRef = await Test.createTestingModule({
      providers: [PlannerService, { provide: PrismaService, useValue: prisma }],
    }).compile();
    service = moduleRef.get(PlannerService);
  });

  it('runs to the Sunday after the last queued stop without `days`', async () => {
    prisma.tripStop.findFirst
      .mockResolvedValueOnce({ windowDate: '2027-01-07' }) // a Thursday
      .mockResolvedValueOnce({ windowEndDate: '2027-01-08' });
    const res = await service.calendar('me', 'my', '2026-12-28');
    expect(res).toMatchObject({ from: '2026-12-28', to: '2027-01-10' });
  });

  it('shows one week when the queue ends sooner, and caps a long one', async () => {
    expect((await service.calendar('me', 'my', '2026-12-28')).to).toBe(
      '2027-01-03',
    );
    prisma.tripStop.findFirst.mockResolvedValueOnce({
      windowDate: '2027-12-01',
    });
    expect((await service.calendar('me', 'my', '2026-12-28')).to).toBe(
      '2027-02-28',
    );
  });

  it('reads the range in the caller company and scope', async () => {
    const res = await service.calendar('me', 'my', '2026-12-28', 7);
    expect(res).toMatchObject({ from: '2026-12-28', to: '2027-01-03' });
    const where = prisma.trip.findMany.mock.calls[0][0].where;
    expect(where.companyId).toBe('co');
    expect(where.truck).toEqual({
      companyId: 'co',
      isActive: true,
      managerId: 'me',
    });
    expect(prisma.dayPlan.findMany.mock.calls[0][0].where.date).toEqual({
      gte: '2026-12-28',
      lte: '2027-01-03',
    });
  });

  it("carries only the caller's own notes, by day", async () => {
    const memo = { truckId: 'A', date: '2026-12-29', content: 'Call' };
    prisma.truckMemo.findMany.mockResolvedValue([memo]);
    const res = await service.calendar('me', 'my', '2026-12-28', 7);
    expect(res.memos).toEqual([memo]);
    expect(prisma.truckMemo.findMany.mock.calls[0][0].where).toMatchObject({
      userId: 'me',
      date: { gte: '2026-12-28', lte: '2027-01-03' },
    });
  });

  it('marks the current open trip per truck, the rest stay queued', async () => {
    prisma.trip.findMany.mockResolvedValue([
      trip('q', 'A', 'ASSIGNED', 2),
      trip('c', 'A', 'ON_WAY', 1, 'LOADED'),
      trip('d', 'A', 'DELIVERED', 0),
      trip('b', 'B', 'ACCEPTED', 3),
    ]);
    prisma.dayPlan.findMany.mockResolvedValue([
      { truckId: 'A', date: '2026-12-28', sentAt: new Date() },
      { truckId: 'B', date: '2026-12-29', sentAt: null },
    ]);
    const res = await service.calendar('me', 'all', '2026-12-28', 7);
    const by = new Map(
      res.trips.map((t): [string, { current: boolean }] => [t.id, t]),
    );
    expect(by.get('c')).toMatchObject({ current: true, loaded: true });
    expect(by.get('q')).toMatchObject({ current: false, loaded: false });
    expect(by.get('d')?.current).toBe(false);
    expect(by.get('b')?.current).toBe(true);
    expect(res.plans).toEqual([
      { truckId: 'A', date: '2026-12-28', sent: true },
      { truckId: 'B', date: '2026-12-29', sent: false },
    ]);
  });

  it('returns nothing without a company', async () => {
    prisma.user.findUnique.mockResolvedValue({ companyId: null });
    const res = await service.calendar('me', 'all', '2026-12-28', 7);
    expect(res.trips).toEqual([]);
    expect(prisma.trip.findMany).not.toHaveBeenCalled();
  });
});

describe('PlannerService.setCardOrder', () => {
  let service: PlannerService;
  let prisma: {
    user: Record<string, jest.Mock>;
    truck: Record<string, jest.Mock>;
    boardPin: Record<string, jest.Mock>;
    $transaction: jest.Mock;
  };

  beforeEach(async () => {
    prisma = {
      user: { findUnique: jest.fn().mockResolvedValue({ companyId: 'co' }) },
      truck: { count: jest.fn().mockResolvedValue(2) },
      boardPin: {
        findMany: jest.fn().mockResolvedValue([]),
        deleteMany: jest.fn(),
        createMany: jest.fn(),
      },
      $transaction: jest.fn().mockResolvedValue([]),
    };
    const moduleRef = await Test.createTestingModule({
      providers: [PlannerService, { provide: PrismaService, useValue: prisma }],
    }).compile();
    service = moduleRef.get(PlannerService);
  });

  it("saves the caller's order, keeping their trucks the list doesn't name below it", async () => {
    prisma.boardPin.findMany.mockResolvedValue([{ truckId: 'hidden' }]);
    await service.setCardOrder('me', 'FREE', ['b', 'a']);
    expect(prisma.boardPin.deleteMany).toHaveBeenCalledWith({
      where: {
        userId: 'me',
        OR: [{ column: 'FREE' }, { truckId: { in: ['b', 'a'] } }],
      },
    });
    const { data } = prisma.boardPin.createMany.mock.calls[0][0];
    expect(
      data.map((d: Record<string, unknown>) => [
        d.userId,
        d.truckId,
        d.position,
      ]),
    ).toEqual([
      ['me', 'b', 0],
      ['me', 'a', 1],
      ['me', 'hidden', 2],
    ]);
  });

  it('an empty list goes back to the automatic order', async () => {
    await service.setCardOrder('me', 'FREE', []);
    expect(prisma.boardPin.deleteMany).toHaveBeenCalledWith({
      where: { userId: 'me', column: 'FREE' },
    });
    expect(prisma.boardPin.createMany).not.toHaveBeenCalled();
  });

  it("refuses another company's truck", async () => {
    prisma.truck.count.mockResolvedValue(1);
    await expect(
      service.setCardOrder('me', 'FREE', ['a', 'foreign']),
    ).rejects.toThrow(NotFoundException);
    expect(prisma.truck.count).toHaveBeenCalledWith({
      where: { id: { in: ['a', 'foreign'] }, companyId: 'co' },
    });
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
});

describe('PlannerService.saveTruckMemo', () => {
  const prisma = {
    user: { findUnique: jest.fn() },
    truck: { findFirst: jest.fn() },
    truckMemo: { upsert: jest.fn(), deleteMany: jest.fn() },
  };
  const service = new PlannerService(prisma as never);

  beforeEach(() => {
    jest.clearAllMocks();
    prisma.user.findUnique.mockResolvedValue({ companyId: 'co' });
    prisma.truck.findFirst.mockResolvedValue({ id: 't' });
  });

  it("keeps the note under the caller's own id; empty text removes it", async () => {
    await service.saveTruckMemo('me', 't', '2026-12-27', 'Brakes');
    expect(prisma.truckMemo.upsert.mock.calls[0][0]).toMatchObject({
      where: {
        userId_truckId_date: {
          userId: 'me',
          truckId: 't',
          date: '2026-12-27',
        },
      },
      update: { content: 'Brakes' },
    });
    await service.saveTruckMemo('me', 't', '2026-12-27', '  ');
    expect(prisma.truckMemo.deleteMany).toHaveBeenCalledWith({
      where: { userId: 'me', truckId: 't', date: '2026-12-27' },
    });
  });

  it('refuses a truck of another company', async () => {
    prisma.truck.findFirst.mockResolvedValue(null);
    await expect(
      service.saveTruckMemo('me', 't', '2026-12-27', 'x'),
    ).rejects.toThrow('errors.truckNotFound');
    expect(prisma.truckMemo.upsert).not.toHaveBeenCalled();
  });
});
