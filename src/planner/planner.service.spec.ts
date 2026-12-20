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
    const by = new Map(res.trips.map((t) => [t.id, t]));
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
