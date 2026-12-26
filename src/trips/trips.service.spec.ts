import { Test } from '@nestjs/testing';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { TripsService } from './trips.service';
import { PrismaService } from 'src/prisma/prisma.service';
import { MessagesGateway } from '../messages/messages.gateway';
import { TripChatSessionsService } from '../messages/trip-chat-sessions.service';
import { PushService } from '../push/push.service';
import { ReactionsService } from '../reactions/reactions.service';

// expo-server-sdk is ESM-only and gets pulled in transitively via
// MessagesGateway / PushService. The real deps are useValue mocks below, so
// this stub just keeps the module graph parseable under jest.
jest.mock('expo-server-sdk', () => ({
  Expo: class {
    static isExpoPushToken() {
      return true;
    }
  },
}));

describe('TripsService', () => {
  let service: TripsService;
  let prisma: {
    trip: Record<string, jest.Mock>;
    truck: Record<string, jest.Mock>;
    user: Record<string, jest.Mock>;
    tripStop: Record<string, jest.Mock>;
    tripStatusEvent: Record<string, jest.Mock>;
    $transaction: jest.Mock;
  };
  let sessions: {
    openInitial: jest.Mock;
    closeAndOpenNew: jest.Mock;
    closeActive: jest.Mock;
    postSystemMessage: jest.Mock;
  };
  let push: { sendLocalizedToUsers: jest.Mock };
  let emit: jest.Mock;
  let toRoom: jest.Mock;
  let socketsLeave: jest.Mock;

  beforeEach(async () => {
    jest.clearAllMocks();

    prisma = {
      trip: {
        create: jest.fn(),
        findFirst: jest.fn(),
        findMany: jest.fn(),
        update: jest.fn().mockResolvedValue({}),
        // The depart prompt claims its ask atomically (count 1 = won the claim).
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        delete: jest.fn().mockResolvedValue({}),
      },
      truck: {
        findUnique: jest.fn().mockResolvedValue(null),
        findFirst: jest.fn(),
        update: jest.fn().mockResolvedValue({}),
      },
      user: {
        findUnique: jest.fn().mockResolvedValue(null),
        // assertUserInCompany: the referenced driver / manager is in-company.
        findFirst: jest.fn().mockResolvedValue({ id: 'u' }),
        findMany: jest.fn().mockResolvedValue([]),
      },
      // Власність на машини міняється однією транзакцією зі списку промісів.
      $transaction: jest.fn().mockResolvedValue([]),
      tripStatusEvent: {
        create: jest.fn().mockResolvedValue({}),
        findFirst: jest.fn().mockResolvedValue(null),
      },
      tripStop: {
        update: jest.fn((a: unknown) => a),
        deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
        createMany: jest.fn().mockResolvedValue({ count: 0 }),
      },
    };
    sessions = {
      openInitial: jest.fn().mockResolvedValue(undefined),
      closeAndOpenNew: jest.fn().mockResolvedValue({ systemMessage: null }),
      closeActive: jest.fn().mockResolvedValue(null),
      postSystemMessage: jest.fn().mockResolvedValue(null),
    };
    push = { sendLocalizedToUsers: jest.fn().mockResolvedValue(undefined) };
    emit = jest.fn();
    toRoom = jest.fn().mockReturnValue({ emit });
    socketsLeave = jest.fn();
    const gateway = {
      server: { to: toRoom, in: jest.fn().mockReturnValue({ socketsLeave }) },
    };

    const moduleRef = await Test.createTestingModule({
      providers: [
        TripsService,
        { provide: PrismaService, useValue: prisma },
        { provide: MessagesGateway, useValue: gateway },
        { provide: TripChatSessionsService, useValue: sessions },
        { provide: PushService, useValue: push },
        { provide: ReactionsService, useValue: {} },
      ],
    }).compile();

    service = moduleRef.get(TripsService);
  });

  // ─── findOne (company scoping) ──────────────────────────────────────────────
  describe('findOne', () => {
    it('throws NotFound when the trip is not in the company', async () => {
      prisma.trip.findFirst.mockResolvedValue(null);
      await expect(service.findOne('t1', 'c1')).rejects.toBeInstanceOf(
        NotFoundException,
      );
      // The company id is part of the query — cross-company reads can't match.
      expect(prisma.trip.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ id: 't1', companyId: 'c1' }),
        }),
      );
    });

    it('returns the trip when found in the company', async () => {
      prisma.trip.findFirst.mockResolvedValue({ id: 't1', companyId: 'c1' });
      await expect(service.findOne('t1', 'c1')).resolves.toMatchObject({
        id: 't1',
        companyId: 'c1',
      });
    });
  });

  // ─── driver data scope (P1-5) ───────────────────────────────────────────────
  describe('driver scope', () => {
    const driver = { id: 'drvA', role: 'DRIVER' };
    const ownTripScope = {
      OR: [
        { driverId: 'drvA' },
        { chatSessions: { some: { driverId: 'drvA' } } },
      ],
    };

    it("a driver opens only trips they drive or drove — another driver's trip is 404", async () => {
      prisma.trip.findFirst.mockResolvedValue(null);
      await expect(
        service.findOne('tOther', 'c1', driver),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(prisma.trip.findFirst.mock.calls[0][0].where).toEqual(
        expect.objectContaining({
          id: 'tOther',
          companyId: 'c1',
          ...ownTripScope,
        }),
      );
    });

    it('on a trip they drove before, the new driver’s phone is hidden', async () => {
      prisma.trip.findFirst.mockResolvedValue({
        id: 't1',
        driver: { id: 'drvB', firstName: 'B', phone: '+48500111222' },
      });
      const trip = await service.findOne('t1', 'c1', driver);
      expect(trip.driver).toEqual({ id: 'drvB', firstName: 'B', phone: null });
    });

    it('their own phone stays on their own trip', async () => {
      prisma.trip.findFirst.mockResolvedValue({
        id: 't1',
        driver: { id: 'drvA', phone: '+48500111222' },
      });
      const trip = await service.findOne('t1', 'c1', driver);
      expect(trip.driver?.phone).toBe('+48500111222');
    });

    it('trips of a truck: a driver gets only their own', async () => {
      prisma.trip.findMany.mockResolvedValue([]);
      await service.findByTruck('tr1', 'c1', driver);
      expect(prisma.trip.findMany.mock.calls[0][0].where).toEqual({
        truckId: 'tr1',
        companyId: 'c1',
        ...ownTripScope,
      });
    });

    it('managers are unaffected: every trip of the truck, phones included', async () => {
      prisma.trip.findMany.mockResolvedValue([
        { id: 't1', driver: { id: 'drvB', phone: '+48500111222' } },
      ]);
      const trips = await service.findByTruck('tr1', 'c1', {
        id: 'm1',
        role: 'MANAGER',
      });
      expect(prisma.trip.findMany.mock.calls[0][0].where).toEqual({
        truckId: 'tr1',
        companyId: 'c1',
      });
      expect(trips[0].driver?.phone).toBe('+48500111222');
    });
  });

  // ─── updateStatus (guarded by findOne) ──────────────────────────────────────
  describe('updateStatus', () => {
    it('refuses to update a trip outside the company', async () => {
      prisma.trip.findFirst.mockResolvedValue(null);
      await expect(
        service.updateStatus('t1', 'c1', { status: 'ON_WAY' } as never),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(prisma.trip.update).not.toHaveBeenCalled();
    });

    it('updates and broadcasts when the trip belongs to the company', async () => {
      prisma.trip.findFirst.mockResolvedValue({ id: 't1', companyId: 'c1' });
      prisma.trip.update.mockResolvedValue({ id: 't1', driverId: 'd1' });

      await service.updateStatus('t1', 'c1', { status: 'ON_WAY' } as never);

      expect(prisma.trip.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 't1' },
          // Leaving ACCEPTED also ends any pending "heading to loading?".
          data: {
            status: 'ON_WAY',
            atUnloading: false,
            departPromptAt: null,
          },
        }),
      );
      expect(emit).toHaveBeenCalledWith('tripUpdated', { tripId: 't1' });
    });
  });

  // ─── driverUpdateStatus (ownership guard) ───────────────────────────────────
  describe('driverUpdateStatus', () => {
    it('forbids a driver from touching a trip that is not theirs', async () => {
      prisma.trip.findFirst.mockResolvedValue(null);
      await expect(
        service.driverUpdateStatus('t1', 'd1', { status: 'ON_WAY' } as never),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(prisma.trip.update).not.toHaveBeenCalled();
      // Ownership is enforced in the query (id + driverId).
      expect(prisma.trip.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ id: 't1', driverId: 'd1' }),
        }),
      );
    });

    it('updates the status for the trip owner', async () => {
      prisma.trip.findFirst.mockResolvedValue({
        id: 't1',
        driverId: 'd1',
        companyId: 'c1',
      });
      prisma.trip.update.mockResolvedValue({ id: 't1', status: 'ON_WAY' });

      const res = await service.driverUpdateStatus('t1', 'd1', {
        status: 'ON_WAY',
      } as never);

      expect(res.status).toBe('ON_WAY');
      expect(prisma.trip.update).toHaveBeenCalled();
    });
  });

  // ─── ON_SITE: at loading / at unloading ─────────────────────────────────────
  describe('on site place', () => {
    const base = {
      id: 't1',
      driverId: 'd1',
      companyId: 'c1',
      managerId: 'm1',
      status: 'ON_WAY',
      atUnloading: false,
    };
    const saved = () =>
      (
        prisma.trip.update.mock.calls[0] as [
          { data: { status: string; atUnloading: boolean } },
        ]
      )[0].data;

    beforeEach(() => {
      prisma.trip.update.mockResolvedValue({ ...base, driver: null });
    });

    it('saves the place the driver picked and tells the manager', async () => {
      prisma.trip.findFirst.mockResolvedValue(base);
      await service.driverUpdateStatus('t1', 'd1', {
        status: 'ON_SITE',
        atUnloading: true,
      } as never);

      expect(saved()).toMatchObject({ status: 'ON_SITE', atUnloading: true });
      expect(emit).toHaveBeenCalledWith(
        'tripStatusNotice',
        expect.objectContaining({ status: 'ON_SITE', atUnloading: true }),
      );
    });

    it('an older app: unloading once the load went on in this run', async () => {
      prisma.trip.findFirst.mockResolvedValue(base);
      prisma.tripStatusEvent.findFirst.mockResolvedValue({
        toStatus: 'LOADED',
      });
      await service.driverUpdateStatus('t1', 'd1', {
        status: 'ON_SITE',
      } as never);
      expect(saved().atUnloading).toBe(true);
    });

    it('logs loading → unloading although both are ON_SITE', async () => {
      prisma.trip.findFirst.mockResolvedValue({ ...base, status: 'ON_SITE' });
      await service.updateStatus('t1', 'c1', {
        status: 'ON_SITE',
        atUnloading: true,
      } as never);
      expect(prisma.tripStatusEvent.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          fromStatus: 'ON_SITE',
          toStatus: 'ON_SITE',
          atUnloading: true,
        }) as unknown,
      });
    });
  });

  // ─── assignDriver (session churn only on real change) ───────────────────────
  describe('assignDriver', () => {
    it('throws NotFound for a trip outside the company', async () => {
      prisma.trip.findFirst.mockResolvedValue(null);
      await expect(
        service.assignDriver('t1', 'c1', 'd2', 'mgr1'),
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    it('refuses a driver of another company (no update, no push)', async () => {
      prisma.trip.findFirst.mockResolvedValue({
        id: 't1',
        companyId: 'c1',
        driverId: 'd1',
        managerId: 'm1',
      });
      prisma.user.findFirst.mockResolvedValue(null);

      await expect(
        service.assignDriver('t1', 'c1', 'foreignDriver', 'mgr1'),
      ).rejects.toThrow('errors.driverNotFound');
      expect(prisma.user.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            id: 'foreignDriver',
            companyId: 'c1',
          }),
        }),
      );
      expect(prisma.trip.update).not.toHaveBeenCalled();
    });

    it('does NOT churn the chat session when the driver is unchanged', async () => {
      prisma.trip.findFirst.mockResolvedValue({
        id: 't1',
        companyId: 'c1',
        driverId: 'd1',
        managerId: 'm1',
      });
      prisma.trip.update.mockResolvedValue({ id: 't1', driverId: 'd1' });

      await service.assignDriver('t1', 'c1', 'd1', 'mgr1');

      expect(sessions.closeAndOpenNew).not.toHaveBeenCalled();
    });

    it('closes + reopens the chat session when the driver changes', async () => {
      prisma.trip.findFirst.mockResolvedValue({
        id: 't1',
        companyId: 'c1',
        driverId: 'd1',
        managerId: 'm1',
      });
      prisma.trip.update.mockResolvedValue({ id: 't1', driverId: 'd2' });
      sessions.closeAndOpenNew.mockResolvedValue({
        systemMessage: { id: 'sys1', content: '[[sys]]' },
      });

      await service.assignDriver('t1', 'c1', 'd2', 'mgr1');

      expect(sessions.closeAndOpenNew).toHaveBeenCalledWith(
        't1',
        'DRIVER_CHANGED',
        'd2',
        'm1',
        'mgr1',
      );
      // System message is broadcast to the trip room.
      expect(emit).toHaveBeenCalledWith(
        'newMessage',
        expect.objectContaining({ id: 'sys1' }),
      );
    });
  });

  // ─── findMyActiveTrip (status-rank tiebreak) ────────────────────────────────
  describe('findMyActiveTrip', () => {
    it('returns null when the driver has no active trip', async () => {
      prisma.trip.findMany.mockResolvedValue([]);
      await expect(service.findMyActiveTrip('d1')).resolves.toBeNull();
    });

    it('prefers the in-progress trip over a freshly-assigned newer one', async () => {
      // The ASSIGNED trip is newer, but the ON_WAY one is what the driver is
      // actually doing — status rank must win over createdAt.
      prisma.trip.findMany.mockResolvedValue([
        { id: 'newAssigned', status: 'ASSIGNED', createdAt: new Date(2000) },
        { id: 'onWay', status: 'ON_WAY', createdAt: new Date(1000) },
      ]);
      const res = await service.findMyActiveTrip('d1');
      expect(res?.id).toBe('onWay');
    });

    it('breaks ties within the same status by the OLDEST (queue order)', async () => {
      // Two accepted loads: the one given first is done first — a queued
      // order must never jump ahead of the current one.
      prisma.trip.findMany.mockResolvedValue([
        { id: 'older', status: 'ACCEPTED', createdAt: new Date(1000) },
        { id: 'newer', status: 'ACCEPTED', createdAt: new Date(5000) },
      ]);
      const res = await service.findMyActiveTrip('d1');
      expect(res?.id).toBe('older');
    });
  });

  // ─── "Are we heading to loading?" ───────────────────────────────────────────
  describe('depart prompt', () => {
    const accepted = {
      id: 't1',
      title: 'NL → DE',
      status: 'ACCEPTED',
      driverId: 'd1',
      managerId: 'm1',
      truckId: 'tr1',
      companyId: 'c1',
      createdAt: new Date(1000),
      departPromptCount: 0,
      departPromptAt: null,
      stops: [{ type: 'LOADING', address: 'Venlo' }],
      truck: { plate: 'AB123' },
    };
    const pushTypes = () =>
      push.sendLocalizedToUsers.mock.calls.map(
        (c) => (c[2] as { data: { type: string } }).data.type,
      );

    it('asks right after OK when the driver has nothing else in progress', async () => {
      prisma.trip.findFirst.mockResolvedValue(accepted);
      prisma.trip.update.mockResolvedValue({ ...accepted, driver: null });
      prisma.trip.findMany.mockResolvedValue([accepted]);

      await service.driverUpdateStatus('t1', 'd1', {
        status: 'ACCEPTED',
      } as never);

      expect(prisma.trip.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ id: 't1', departPromptCount: 0 }),
          data: expect.objectContaining({ departPromptCount: 1 }),
        }),
      );
      expect(pushTypes()).toEqual(['TRIP_STATUS', 'DEPART_PROMPT']);
      expect(emit).toHaveBeenCalledWith(
        'departPrompt',
        expect.objectContaining({
          tripId: 't1',
          body: 'NL → DE\nVenlo',
          promptNo: 1,
        }),
      );
    });

    it('does not ask for a queued load while another one is on the road', async () => {
      prisma.trip.findFirst.mockResolvedValue(accepted);
      prisma.trip.update.mockResolvedValue({ ...accepted, driver: null });
      prisma.trip.findMany.mockResolvedValue([
        accepted,
        { ...accepted, id: 'cur', status: 'ON_WAY', createdAt: new Date(10) },
      ]);

      await service.driverUpdateStatus('t1', 'd1', {
        status: 'ACCEPTED',
      } as never);

      expect(pushTypes()).toEqual(['TRIP_STATUS']);
    });

    it('asks about the next accepted load once the current one is delivered', async () => {
      prisma.trip.findFirst.mockResolvedValue({ ...accepted, id: 'cur' });
      prisma.trip.update.mockResolvedValue({ ...accepted, driver: null });
      // After delivery only the queued, already-accepted load is open.
      prisma.trip.findMany.mockResolvedValue([accepted]);

      await service.driverUpdateStatus('cur', 'd1', {
        status: 'DELIVERED',
      } as never);

      expect(pushTypes()).toContain('DEPART_PROMPT');
    });

    it('"No" re-schedules the question in 20 minutes', async () => {
      prisma.trip.findFirst.mockResolvedValue({
        ...accepted,
        departPromptCount: 1,
      });
      const before = Date.now();

      await service.answerDepart('t1', 'd1', false);

      const data = prisma.trip.update.mock.calls[0][0].data as {
        departPromptAt: Date;
      };
      expect(data.departPromptAt.getTime()).toBeGreaterThanOrEqual(
        before + 20 * 60 * 1000,
      );
      expect(push.sendLocalizedToUsers).not.toHaveBeenCalled();
    });

    it('"No" to the 3rd question tells the manager and stops asking', async () => {
      prisma.trip.findFirst.mockResolvedValue({
        ...accepted,
        departPromptCount: 3,
      });

      await service.answerDepart('t1', 'd1', false);

      expect(prisma.trip.updateMany).toHaveBeenCalledWith({
        where: { id: 't1', departPromptAt: { not: null } },
        data: { departPromptAt: null },
      });
      expect(pushTypes()).toEqual(['TRIP_NOT_DEPARTED']);
      expect(push.sendLocalizedToUsers.mock.calls[0][0]).toEqual(['m1']);
      expect(emit).toHaveBeenCalledWith(
        'tripStatusNotice',
        expect.objectContaining({ kind: 'NOT_DEPARTED', title: 'NL → DE' }),
      );
    });

    it('"Yes" sets the trip on its way', async () => {
      prisma.trip.findFirst.mockResolvedValue(accepted);
      prisma.trip.update.mockResolvedValue({
        ...accepted,
        status: 'ON_WAY',
        driver: null,
      });
      prisma.trip.findMany.mockResolvedValue([]);

      await service.answerDepart('t1', 'd1', true);

      expect(prisma.trip.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: {
            status: 'ON_WAY',
            atUnloading: false,
            departPromptAt: null,
          },
        }),
      );
    });

    it('asks once when another request already claimed the same question', async () => {
      prisma.trip.findMany
        .mockResolvedValueOnce([{ ...accepted, departPromptCount: 1 }]) // due
        .mockResolvedValueOnce([accepted]); // findMyActiveTrip
      // e.g. a second instance's cron got there first
      prisma.trip.updateMany.mockResolvedValueOnce({ count: 0 });
      await service.checkDepartPrompts();
      expect(pushTypes()).toEqual([]);
      expect(emit).not.toHaveBeenCalledWith('departPrompt', expect.anything());
    });

    it('cron re-asks an unanswered question, then gives up after the 3rd', async () => {
      prisma.trip.findMany
        .mockResolvedValueOnce([{ ...accepted, departPromptCount: 1 }]) // due
        .mockResolvedValueOnce([accepted]); // findMyActiveTrip
      await service.checkDepartPrompts();
      expect(pushTypes()).toEqual(['DEPART_PROMPT']);

      push.sendLocalizedToUsers.mockClear();
      prisma.trip.findMany
        .mockResolvedValueOnce([{ ...accepted, departPromptCount: 3 }])
        .mockResolvedValueOnce([accepted]);
      await service.checkDepartPrompts();
      expect(pushTypes()).toEqual(['TRIP_NOT_DEPARTED']);
    });

    it('tells the manager once when the give-up was already claimed', async () => {
      prisma.trip.findFirst.mockResolvedValue({
        ...accepted,
        departPromptCount: 3,
      });
      // e.g. the cron on another instance, or "No" from a second device
      prisma.trip.updateMany.mockResolvedValueOnce({ count: 0 });

      await service.answerDepart('t1', 'd1', false);

      expect(pushTypes()).toEqual([]);
      expect(emit).not.toHaveBeenCalledWith(
        'tripStatusNotice',
        expect.anything(),
      );
    });
  });

  // ─── remove (company scoping + who may delete) ─────────────────────────────
  describe('remove', () => {
    const teamlead = { id: 'tl1', role: 'TEAMLEAD' };
    const trip = { id: 't1', companyId: 'c1', truckId: 'tr1', title: 'Load A' };

    it('refuses to delete a trip outside the company', async () => {
      prisma.trip.findFirst.mockResolvedValue(null);
      await expect(service.remove('t1', 'c1', teamlead)).rejects.toBeInstanceOf(
        NotFoundException,
      );
      expect(prisma.trip.update).not.toHaveBeenCalled();
    });

    it('lets a teamlead delete any in-company trip', async () => {
      prisma.trip.findFirst.mockResolvedValue(trip);
      const res = await service.remove('t1', 'c1', teamlead);
      expect(prisma.trip.update).toHaveBeenCalledWith({
        where: { id: 't1' },
        data: { deletedAt: expect.any(Date), deletedById: expect.any(String) },
      });
      expect(res.message).toContain('Load A');
      // A teamlead is trusted outright, so the truck is never looked up.
      expect(prisma.truck.findUnique).not.toHaveBeenCalled();
    });

    it('lets the truck manager delete the trip', async () => {
      prisma.trip.findFirst.mockResolvedValue(trip);
      prisma.truck.findUnique.mockResolvedValue({ managerId: 'm1' });
      await service.remove('t1', 'c1', { id: 'm1', role: 'MANAGER' });
      expect(prisma.trip.update).toHaveBeenCalledWith({
        where: { id: 't1' },
        data: { deletedAt: expect.any(Date), deletedById: expect.any(String) },
      });
    });

    it('refuses a manager who does not hold the truck', async () => {
      prisma.trip.findFirst.mockResolvedValue(trip);
      // The truck belongs to someone else — responsibility follows the truck,
      // not whoever happens to be in the same company.
      prisma.truck.findUnique.mockResolvedValue({ managerId: 'm2' });
      await expect(
        service.remove('t1', 'c1', { id: 'm1', role: 'MANAGER' }),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(prisma.trip.update).not.toHaveBeenCalled();
    });
  });

  // ─── assignTruck (перепризначення рейсу на іншу машину) ────────────────────
  describe('assignTruck', () => {
    const admin = { id: 'a1', role: 'ADMIN' };
    const tripRow = {
      id: 't1',
      companyId: 'c1',
      truckId: 'truckA',
      driverId: 'driverA',
      managerId: 'm1',
      truck: { id: 'truckA', plate: 'AAA111', currentDriverId: 'driverA' },
    };
    // За замовчуванням цільова машина вже за тим самим менеджером, що веде
    // рейс — тоді власність не чіпається і тести лишаються про переїзд.
    const targetTruck = {
      id: 'truckB',
      plate: 'BBB222',
      currentDriverId: 'driverB',
      managerId: 'm1',
    };
    const blockingTrip = {
      id: 't2',
      title: 'Load B',
      orderNumber: null,
      status: 'ON_WAY',
      driverId: 'driverB',
      driver: { id: 'driverB', firstName: 'Bob', lastName: null },
    };
    /** What trip.update returns — moveTripToTruck reads stops/title/managerId. */
    const movedTrip = (over: Record<string, unknown> = {}) => ({
      id: 't1',
      title: 'Load A',
      managerId: 'm1',
      truckId: 'truckB',
      driverId: 'driverB',
      status: 'ASSIGNED',
      stops: [],
      ...over,
    });

    it('tells the new driver of a trip already under way without asking to accept it', async () => {
      prisma.trip.findFirst
        .mockResolvedValueOnce({ ...tripRow, status: 'LOADED' })
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({ id: 't1' });
      prisma.truck.findFirst.mockResolvedValue(targetTruck);
      prisma.trip.update.mockResolvedValue(movedTrip({ status: 'LOADED' }));

      await service.assignTruck('t1', 'c1', { truckId: 'truckB' }, admin);

      expect(prisma.trip.update.mock.calls[0][0].data).toEqual({
        truckId: 'truckB',
        driverId: 'driverB',
      });
      expect(push.sendLocalizedToUsers).toHaveBeenCalledWith(
        ['driverB'],
        expect.any(Function),
        expect.objectContaining({
          data: expect.objectContaining({
            type: 'TRUCK_CHANGED',
            tripId: 't1',
          }),
        }),
      );
    });

    it('lets any manager of the company reassign, not just the trip owner', async () => {
      prisma.trip.findFirst
        .mockResolvedValueOnce(tripRow)
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({ id: 't1' });
      prisma.truck.findFirst.mockResolvedValue(targetTruck);
      prisma.trip.update.mockResolvedValue(movedTrip());

      await service.assignTruck(
        't1',
        'c1',
        { truckId: 'truckB' },
        // не менеджер цього рейсу — перецеп однаково дозволений
        { id: 'someoneElse', role: 'MANAGER' },
      );

      expect(prisma.trip.update).toHaveBeenCalled();
    });

    it('refuses a truck with no driver — there would be nobody to push to', async () => {
      prisma.trip.findFirst.mockResolvedValue(tripRow);
      prisma.truck.findFirst.mockResolvedValue({
        ...targetTruck,
        currentDriverId: null,
      });
      await expect(
        service.assignTruck('t1', 'c1', { truckId: 'truckB' }, admin),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(prisma.trip.update).not.toHaveBeenCalled();
    });

    it('reports a conflict instead of overwriting a truck that already runs a trip', async () => {
      prisma.trip.findFirst
        .mockResolvedValueOnce(tripRow)
        .mockResolvedValueOnce(blockingTrip);
      prisma.truck.findFirst.mockResolvedValue(targetTruck);

      await expect(
        service.assignTruck('t1', 'c1', { truckId: 'truckB' }, admin),
      ).rejects.toBeInstanceOf(ConflictException);
      // Nothing moved — the caller has to pick a strategy first.
      expect(prisma.trip.update).not.toHaveBeenCalled();
      expect(sessions.closeAndOpenNew).not.toHaveBeenCalled();
    });

    it('moves the trip onto a free truck with its driver, keeping its status', async () => {
      prisma.trip.findFirst
        .mockResolvedValueOnce(tripRow)
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({ id: 't1' });
      prisma.truck.findFirst.mockResolvedValue(targetTruck);
      prisma.trip.update.mockResolvedValue(movedTrip());

      await service.assignTruck('t1', 'c1', { truckId: 'truckB' }, admin);

      expect(prisma.trip.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 't1' },
          data: {
            truckId: 'truckB',
            driverId: 'driverB',
          },
        }),
      );
      // A fresh chat session for the new driver, the old one closed as a truck
      // change rather than a plain driver swap.
      expect(sessions.closeAndOpenNew).toHaveBeenCalledWith(
        't1',
        'TRUCK_CHANGED',
        'driverB',
        'm1',
        'a1',
      );
      expect(push.sendLocalizedToUsers).toHaveBeenCalledWith(
        ['driverB'],
        expect.any(Function),
        expect.objectContaining({
          data: expect.objectContaining({ type: 'NEW_TRIP', tripId: 't1' }),
        }),
      );
      // The previous driver is told too, so the trip leaves their list at once.
      expect(toRoom).toHaveBeenCalledWith('driverA');
    });

    it('moves the truck to the trip manager and hands the freed one over', async () => {
      prisma.trip.findFirst
        .mockResolvedValueOnce(tripRow)
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({ id: 't1' });
      // Цільова машина за іншим менеджером — саме цей випадок і міняє власність.
      prisma.truck.findFirst.mockResolvedValue({
        ...targetTruck,
        managerId: 'm2',
      });
      prisma.trip.update.mockResolvedValue(movedTrip());
      prisma.truck.findUnique.mockResolvedValue({
        plate: 'BBB222',
        currentDriverId: null,
      });

      await service.assignTruck('t1', 'c1', { truckId: 'truckB' }, admin);

      const [ops] = prisma.$transaction.mock.calls[0] as [unknown[]];
      expect(ops).toHaveLength(2);
      expect(prisma.truck.update).toHaveBeenNthCalledWith(1, {
        where: { id: 'truckB' },
        data: { managerId: 'm1' },
      });
      // Менеджер, що втратив машину, отримує звільнену.
      expect(prisma.truck.update).toHaveBeenNthCalledWith(2, {
        where: { id: 'truckA' },
        data: { managerId: 'm2' },
      });
    });

    it('leaves the freed truck alone when the target had no manager', async () => {
      prisma.trip.findFirst
        .mockResolvedValueOnce(tripRow)
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({ id: 't1' });
      prisma.truck.findFirst.mockResolvedValue({
        ...targetTruck,
        managerId: null,
      });
      prisma.trip.update.mockResolvedValue(movedTrip());
      prisma.truck.findUnique.mockResolvedValue({
        plate: 'BBB222',
        currentDriverId: null,
      });

      await service.assignTruck('t1', 'c1', { truckId: 'truckB' }, admin);

      // Нема кому віддати — інакше лишилась би машина без менеджера.
      expect(prisma.truck.update).toHaveBeenCalledTimes(1);
      expect(prisma.truck.update).toHaveBeenCalledWith({
        where: { id: 'truckB' },
        data: { managerId: 'm1' },
      });
    });

    it('tells the drivers of both trucks who their manager is now', async () => {
      prisma.trip.findFirst
        .mockResolvedValueOnce(tripRow)
        .mockResolvedValueOnce(null)
        // активний рейс цільової машини (наш, щойно переїхав)
        .mockResolvedValueOnce({ id: 't1', managerId: 'm1' })
        // активний рейс звільненої машини — його немає
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({ id: 't1' });
      prisma.truck.findFirst.mockResolvedValue({
        ...targetTruck,
        managerId: 'm2',
      });
      prisma.trip.update.mockResolvedValue(movedTrip());
      prisma.truck.findUnique
        .mockResolvedValueOnce({ plate: 'BBB222', currentDriverId: 'driverB' })
        .mockResolvedValueOnce({ plate: 'AAA111', currentDriverId: 'driverA' });
      prisma.user.findUnique.mockResolvedValue({
        firstName: 'Mike',
        lastName: null,
      });

      await service.assignTruck('t1', 'c1', { truckId: 'truckB' }, admin);

      // Системний рядок лягає в ЖИВУ сесію: чат менеджера не рветься.
      expect(sessions.postSystemMessage).toHaveBeenCalledWith(
        't1',
        'sys.managerAssigned',
        expect.objectContaining({ plate: 'BBB222' }),
        'a1',
      );
      // Обидва водії отримують пуш про зміну менеджера машини.
      const managerPushes = push.sendLocalizedToUsers.mock.calls.filter(
        (call) =>
          (call[2] as { data?: { type?: string } })?.data?.type ===
          'MANAGER_CHANGED',
      );
      expect(managerPushes.map((call) => call[0])).toEqual([
        ['driverB'],
        ['driverA'],
      ]);
    });

    it('swaps the two trips when asked, moving the blocking one to the freed truck', async () => {
      prisma.trip.findFirst
        .mockResolvedValueOnce(tripRow)
        .mockResolvedValueOnce(blockingTrip)
        .mockResolvedValueOnce({ id: 't1' });
      prisma.truck.findFirst.mockResolvedValue(targetTruck);
      prisma.trip.update
        .mockResolvedValueOnce(movedTrip())
        .mockResolvedValueOnce(
          movedTrip({ id: 't2', truckId: 'truckA', driverId: 'driverA' }),
        );

      await service.assignTruck(
        't1',
        'c1',
        { truckId: 'truckB', onConflict: 'SWAP' },
        admin,
      );

      expect(prisma.trip.update).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({
          where: { id: 't2' },
          data: {
            truckId: 'truckA',
            driverId: 'driverA',
          },
        }),
      );
      expect(sessions.closeAndOpenNew).toHaveBeenCalledTimes(2);
    });

    it('gives each truck to the manager of the trip that lands on it', async () => {
      // Зустрічний рейс веде НЕ менеджер цільової машини — саме тут стара
      // логіка розʼїжджалась: звільнена машина йшла не тому, хто на неї переїхав.
      prisma.trip.findFirst
        .mockResolvedValueOnce(tripRow)
        .mockResolvedValueOnce({ ...blockingTrip, managerId: 'm3' })
        .mockResolvedValueOnce({ id: 't1' });
      prisma.truck.findFirst.mockResolvedValue({
        ...targetTruck,
        managerId: 'm2',
      });
      prisma.trip.update
        .mockResolvedValueOnce(movedTrip())
        .mockResolvedValueOnce(
          movedTrip({ id: 't2', truckId: 'truckA', driverId: 'driverA' }),
        );
      // без водіїв announceTruckManager нічого не шукає далі
      prisma.truck.findUnique.mockResolvedValue({
        plate: 'AAA111',
        currentDriverId: null,
      });

      await service.assignTruck(
        't1',
        'c1',
        { truckId: 'truckB', onConflict: 'SWAP' },
        admin,
      );

      expect(prisma.truck.update).toHaveBeenCalledWith({
        where: { id: 'truckB' },
        data: { managerId: 'm1' },
      });
      expect(prisma.truck.update).toHaveBeenCalledWith({
        where: { id: 'truckA' },
        data: { managerId: 'm3' },
      });
    });

    it('completes the blocking trip when asked, freeing the truck', async () => {
      prisma.trip.findFirst
        .mockResolvedValueOnce(tripRow)
        .mockResolvedValueOnce(blockingTrip)
        .mockResolvedValueOnce({ id: 't1' });
      prisma.truck.findFirst.mockResolvedValue(targetTruck);
      prisma.trip.update
        .mockResolvedValueOnce(movedTrip())
        .mockResolvedValueOnce({ id: 't2', driverId: 'driverB' });

      await service.assignTruck(
        't1',
        'c1',
        { truckId: 'truckB', onConflict: 'COMPLETE_OTHER' },
        admin,
      );

      expect(prisma.trip.update).toHaveBeenNthCalledWith(2, {
        where: { id: 't2' },
        data: { status: 'DELIVERED' },
      });
      expect(sessions.closeActive).toHaveBeenCalledWith('t2', 'TRIP_COMPLETED');
      // Only the moved trip gets a new session; the completed one just ends.
      expect(sessions.closeAndOpenNew).toHaveBeenCalledTimes(1);
    });

    describe('REASSIGN (blocking trip goes to a third truck)', () => {
      const thirdTruck = {
        id: 'truckC',
        plate: 'CCC333',
        currentDriverId: 'driverC',
      };
      const opts = {
        truckId: 'truckB',
        onConflict: 'REASSIGN' as const,
        reassignToTruckId: 'truckC',
      };
      /** trip.findFirst order: moved trip, blocking trip, third-truck busy check. */
      const setup = (busy: unknown = null) => {
        prisma.trip.findFirst
          .mockResolvedValueOnce(tripRow)
          .mockResolvedValueOnce(blockingTrip)
          .mockResolvedValueOnce(busy)
          .mockResolvedValue({ id: 't1' });
        prisma.truck.findFirst
          .mockResolvedValueOnce(targetTruck)
          .mockResolvedValueOnce(thirdTruck);
      };

      it('moves both trips in ONE transaction', async () => {
        setup();
        prisma.$transaction.mockResolvedValueOnce([
          movedTrip(),
          movedTrip({ id: 't2', truckId: 'truckC', driverId: 'driverC' }),
        ]);

        await service.assignTruck('t1', 'c1', opts, admin);

        const [ops] = prisma.$transaction.mock.calls[0] as [unknown[]];
        expect(ops).toHaveLength(2);
        expect(prisma.trip.update).toHaveBeenNthCalledWith(
          1,
          expect.objectContaining({
            where: { id: 't1' },
            data: { truckId: 'truckB', driverId: 'driverB' },
          }),
        );
        expect(prisma.trip.update).toHaveBeenNthCalledWith(
          2,
          expect.objectContaining({
            where: { id: 't2' },
            data: { truckId: 'truckC', driverId: 'driverC' },
          }),
        );
        // Each trip keeps its own chat: a new session per moved trip.
        expect(sessions.closeAndOpenNew).toHaveBeenCalledTimes(2);
        expect(push.sendLocalizedToUsers).toHaveBeenCalledWith(
          ['driverC'],
          expect.any(Function),
          expect.objectContaining({
            data: expect.objectContaining({ type: 'NEW_TRIP', tripId: 't2' }),
          }),
        );
      });

      it.each([
        ['same as the target truck', 'truckB'],
        ['same as the current truck', 'truckA'],
        ['missing', undefined],
      ])('rejects a third truck that is %s', async (_n, id) => {
        prisma.trip.findFirst
          .mockResolvedValueOnce(tripRow)
          .mockResolvedValueOnce(blockingTrip);
        prisma.truck.findFirst.mockResolvedValueOnce(targetTruck);

        await expect(
          service.assignTruck(
            't1',
            'c1',
            { ...opts, reassignToTruckId: id },
            admin,
          ),
        ).rejects.toBeInstanceOf(BadRequestException);
        expect(prisma.$transaction).not.toHaveBeenCalled();
        expect(prisma.trip.update).not.toHaveBeenCalled();
      });

      it('rejects an inactive / foreign-company truck (not found in scope)', async () => {
        prisma.trip.findFirst
          .mockResolvedValueOnce(tripRow)
          .mockResolvedValueOnce(blockingTrip);
        prisma.truck.findFirst
          .mockResolvedValueOnce(targetTruck)
          .mockResolvedValueOnce(null);

        await expect(
          service.assignTruck('t1', 'c1', opts, admin),
        ).rejects.toBeInstanceOf(NotFoundException);
        expect(prisma.truck.findFirst).toHaveBeenLastCalledWith(
          expect.objectContaining({
            where: { id: 'truckC', companyId: 'c1', isActive: true },
          }),
        );
        expect(prisma.trip.update).not.toHaveBeenCalled();
      });

      it('rejects a third truck without a driver', async () => {
        prisma.trip.findFirst
          .mockResolvedValueOnce(tripRow)
          .mockResolvedValueOnce(blockingTrip);
        prisma.truck.findFirst
          .mockResolvedValueOnce(targetTruck)
          .mockResolvedValueOnce({ ...thirdTruck, currentDriverId: null });

        await expect(
          service.assignTruck('t1', 'c1', opts, admin),
        ).rejects.toBeInstanceOf(BadRequestException);
        expect(prisma.trip.update).not.toHaveBeenCalled();
      });

      it('answers 409 when the third truck is busy, without chaining', async () => {
        setup({
          id: 't3',
          title: 'Load C',
          orderNumber: null,
          status: 'ON_WAY',
        });

        await expect(
          service.assignTruck('t1', 'c1', opts, admin),
        ).rejects.toBeInstanceOf(ConflictException);
        expect(prisma.$transaction).not.toHaveBeenCalled();
        expect(prisma.trip.update).not.toHaveBeenCalled();
        expect(sessions.closeAndOpenNew).not.toHaveBeenCalled();
      });

      it('rolls back: a failed transaction leaves chats and pushes untouched', async () => {
        setup();
        prisma.$transaction.mockRejectedValueOnce(new Error('db down'));

        await expect(
          service.assignTruck('t1', 'c1', opts, admin),
        ).rejects.toThrow('db down');
        expect(sessions.closeAndOpenNew).not.toHaveBeenCalled();
        expect(push.sendLocalizedToUsers).not.toHaveBeenCalled();
      });
    });
  });

  // ─── deleted trips: readable, never live ───────────────────────────────────
  describe('deleted trips', () => {
    const teamlead = { id: 'tl', role: 'TEAMLEAD' };

    it('remove stamps deletedAt + deletedById and notifies the driver', async () => {
      prisma.trip.findFirst.mockResolvedValue({
        id: 't1',
        title: 'T',
        truckId: 'tr1',
        companyId: 'c1',
        driverId: 'd1',
      });
      await service.remove('t1', 'c1', teamlead);
      const data = prisma.trip.update.mock.calls[0][0].data;
      expect(data.deletedAt).toBeInstanceOf(Date);
      expect(data.deletedById).toBe('tl');
      expect(toRoom).toHaveBeenCalled();
    });

    it('a deleted trip cannot be deleted again or edited: findOne is strict by default', async () => {
      prisma.trip.findFirst.mockResolvedValue(null);
      await expect(service.findOne('t1', 'c1')).rejects.toBeInstanceOf(
        NotFoundException,
      );
      expect(prisma.trip.findFirst.mock.calls[0][0].where).toEqual(
        expect.objectContaining({ deletedAt: null }),
      );
    });

    it('findOne with includeDeleted opens it and names who deleted it', async () => {
      prisma.trip.findFirst.mockResolvedValue({
        id: 't1',
        deletedAt: new Date(),
        deletedById: 'u9',
      });
      prisma.user.findMany.mockResolvedValue([
        { id: 'u9', firstName: 'Ola', lastName: 'K' },
      ]);
      const trip = await service.findOne('t1', 'c1', undefined, {
        includeDeleted: true,
      });
      expect(prisma.trip.findFirst.mock.calls[0][0].where).not.toHaveProperty(
        'deletedAt',
      );
      expect(trip.deletedBy).toEqual({
        id: 'u9',
        firstName: 'Ola',
        lastName: 'K',
      });
    });

    it('manager list, truck list and driver list include deleted trips', async () => {
      prisma.trip.findMany.mockResolvedValue([]);
      await service.findAll('c1');
      await service.findByTruck('tr1', 'c1', { id: 'm1', role: 'MANAGER' });
      await service.findMyTrips('d1');
      for (const call of prisma.trip.findMany.mock.calls) {
        expect(call[0].where).not.toHaveProperty('deletedAt');
      }
    });

    it('the current/active trip of a driver never includes a deleted one', async () => {
      prisma.trip.findMany.mockResolvedValue([]);
      await service.findMyActiveTrip('d1');
      expect(prisma.trip.findMany.mock.calls[0][0].where).toEqual(
        expect.objectContaining({ deletedAt: null }),
      );
    });

    it('status changes by a driver are refused on a deleted trip', async () => {
      prisma.trip.findFirst.mockResolvedValue(null);
      await expect(
        service.driverUpdateStatus('t1', 'd1', { status: 'ON_WAY' } as never),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(prisma.trip.findFirst.mock.calls[0][0].where).toEqual(
        expect.objectContaining({ deletedAt: null }),
      );
    });

    it('restore clears deletedAt and deletedById', async () => {
      prisma.trip.findFirst.mockResolvedValue({
        id: 't1',
        deletedAt: new Date(),
        deletedById: 'u9',
        truckId: 'tr1',
        companyId: 'c1',
        driverId: 'd1',
      });
      await service.restore('t1', 'c1', teamlead);
      expect(prisma.trip.update.mock.calls[0][0].data).toEqual({
        deletedAt: null,
        deletedById: null,
      });
    });

    it('restore: a manager of another truck is refused', async () => {
      prisma.trip.findFirst.mockResolvedValue({
        id: 't1',
        deletedAt: new Date(),
        truckId: 'tr1',
        companyId: 'c1',
        driverId: 'd1',
      });
      prisma.truck.findUnique.mockResolvedValue({ managerId: 'someoneElse' });
      await expect(
        service.restore('t1', 'c1', { id: 'm1', role: 'MANAGER' }),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(prisma.trip.update).not.toHaveBeenCalled();
    });
  });

  describe('shiftDates', () => {
    const open = {
      title: 'A → B',
      orderNumber: null,
      status: 'ASSIGNED',
      companyId: 'c1',
      driverId: 'd1',
      managerId: 'm1',
      truck: { managerId: 'm2' },
      statusEvents: [],
      stops: [
        {
          id: 's1',
          type: 'LOADING',
          windowDate: '2026-12-20',
          windowEndDate: null,
        },
        {
          id: 's2',
          type: 'UNLOADING',
          windowDate: '2026-12-22',
          windowEndDate: null,
        },
      ],
    };

    it('moves the stops, tells the clients and returns whom to write to', async () => {
      prisma.trip.findFirst.mockResolvedValue(open);
      const res = await service.shiftDates('t1', 'c1', 2, {
        id: 'm1',
        role: 'MANAGER',
      });
      expect(
        prisma.tripStop.update.mock.calls.map((c) => c[0].data.windowDate),
      ).toEqual(['2026-12-22', '2026-12-24']);
      expect(res).toMatchObject({ driverId: 'd1', managerId: 'm1' });
      expect(emit).toHaveBeenCalledWith('tripUpdated', { tripId: 't1' });
    });

    it("refuses another manager's trip, a delivered one and no company", async () => {
      prisma.trip.findFirst.mockResolvedValue(open);
      await expect(
        service.shiftDates('t1', 'c1', 2, { id: 'x', role: 'MANAGER' }),
      ).rejects.toBeInstanceOf(ForbiddenException);
      prisma.trip.findFirst.mockResolvedValue({ ...open, status: 'DELIVERED' });
      await expect(
        service.shiftDates('t1', 'c1', 2, { id: 'm1', role: 'MANAGER' }),
      ).rejects.toBeInstanceOf(BadRequestException);
      await expect(
        service.shiftDates('t1', null, 2, { id: 'm1', role: 'MANAGER' }),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(prisma.tripStop.update).not.toHaveBeenCalled();
    });
  });
});
