import { Test } from '@nestjs/testing';
import { ConflictException, NotFoundException } from '@nestjs/common';
import { TrucksService } from './trucks.service';
import { PrismaService } from 'src/prisma/prisma.service';
import { TripChatSessionsService } from '../messages/trip-chat-sessions.service';
import { MessagesGateway } from '../messages/messages.gateway';
import { PushService } from '../push/push.service';

// expo-server-sdk is ESM-only, pulled in transitively via the gateway / push
// import chain; the real deps are useValue mocks, so this stub just keeps the
// module graph parseable under jest.
jest.mock('expo-server-sdk', () => ({
  Expo: class {
    static isExpoPushToken() {
      return true;
    }
  },
}));

describe('TrucksService', () => {
  let service: TrucksService;
  let prisma: {
    truck: Record<string, jest.Mock>;
    truckNote: Record<string, jest.Mock>;
    $queryRaw: jest.Mock;
  };

  beforeEach(async () => {
    jest.clearAllMocks();

    prisma = {
      $queryRaw: jest.fn().mockResolvedValue([]),
      truck: {
        findFirst: jest.fn(),
        findMany: jest.fn().mockResolvedValue([]),
        create: jest.fn().mockResolvedValue({ id: 'new' }),
        update: jest.fn().mockResolvedValue({}),
      },
      truckNote: {
        create: jest.fn().mockResolvedValue({ id: 'n1' }),
        findUnique: jest.fn(),
        findMany: jest.fn().mockResolvedValue([]),
        delete: jest.fn().mockResolvedValue({}),
      },
    };

    const moduleRef = await Test.createTestingModule({
      providers: [
        TrucksService,
        { provide: PrismaService, useValue: prisma },
        { provide: TripChatSessionsService, useValue: {} },
        { provide: MessagesGateway, useValue: { server: { to: jest.fn() } } },
        { provide: PushService, useValue: {} },
      ],
    }).compile();

    service = moduleRef.get(TrucksService);
  });

  // ─── findMyTrucks (lastMessageAt) ───────────────────────────────────────────
  describe('findMyTrucks lastMessageAt', () => {
    const truck = (id: string) => ({ id, trips: [] });

    it('maps the newest message time per truck and null when none', async () => {
      prisma.truck.findMany.mockResolvedValue([truck('a'), truck('b')]);
      prisma.$queryRaw.mockResolvedValue([
        { truckId: 'a', lastMessageAt: new Date('2026-12-01T10:00:00Z') },
      ]);
      const res = await service.findMyTrucks('me', 'co');
      expect(res.find((t: any) => t.id === 'a')!.lastMessageAt).toBe(
        '2026-12-01T10:00:00.000Z',
      );
      expect(res.find((t: any) => t.id === 'b')!.lastMessageAt).toBeNull();
    });

    it('scopes to the caller and skips system/deleted items in one query', async () => {
      prisma.truck.findMany.mockResolvedValue([truck('a')]);
      await service.findMyTrucks('me', 'co');
      expect(prisma.$queryRaw).toHaveBeenCalledTimes(1);
      const sql = prisma.$queryRaw.mock.calls[0][0];
      const text = sql.sql ?? sql.strings.join('?');
      expect(sql.values).toContain('me');
      expect(sql.values).toContain('a');
      expect(text).toContain('"isSystem" = false');
      expect(text).toContain('s."managerId"');
      expect(text).toContain('tm."managerId"');
      expect(text).toContain('"deletedAt" IS NULL');
    });

    it('counts DMs with the driver only for a truck without a trip', async () => {
      prisma.truck.findMany.mockResolvedValue([
        { id: 'idle', trips: [], currentDriver: { id: 'd1' } },
        {
          id: 'busy',
          trips: [{ status: 'ON_WAY', createdAt: new Date() }],
          currentDriver: { id: 'd2' },
        },
      ]);
      prisma.$queryRaw.mockImplementation((q: { values: unknown[] }) =>
        Promise.resolve(
          q.values.includes('d1')
            ? [{ peerId: 'd1', lastAt: new Date('2026-12-19T17:05:00Z') }]
            : [
                {
                  truckId: 'idle',
                  lastMessageAt: new Date('2026-12-01T00:00:00Z'),
                },
                {
                  truckId: 'busy',
                  lastMessageAt: new Date('2026-12-18T00:00:00Z'),
                },
              ],
        ),
      );
      const res = await service.findMyTrucks('me', 'co');
      const by = (id: string) =>
        res.find((t: any) => t.id === id)!.lastMessageAt;
      expect(by('idle')).toBe('2026-12-19T17:05:00.000Z');
      expect(by('busy')).toBe('2026-12-18T00:00:00.000Z');
      // The DM query asks only about the idle truck's driver, in my chats.
      const dmCall = prisma.$queryRaw.mock.calls.find((c) =>
        c[0].values.includes('d1'),
      )!;
      expect(dmCall[0].values).toContain('me');
      expect(dmCall[0].values).not.toContain('d2');
    });

    it('does not query when the manager has no trucks', async () => {
      prisma.truck.findMany.mockResolvedValue([]);
      expect(await service.findMyTrucks('me', 'co')).toEqual([]);
      expect(prisma.$queryRaw).not.toHaveBeenCalled();
    });
  });

  // ─── findOne (company scoping) ──────────────────────────────────────────────
  describe('findOne', () => {
    it('throws NotFound when the truck is not in the company', async () => {
      prisma.truck.findFirst.mockResolvedValue(null);
      await expect(service.findOne('tr1', 'c1')).rejects.toBeInstanceOf(
        NotFoundException,
      );
      expect(prisma.truck.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ id: 'tr1', companyId: 'c1' }),
        }),
      );
    });
  });

  // ─── create (one plate per company) ─────────────────────────────────────────
  describe('create', () => {
    it('refuses a plate the company already has (case/spaces/dashes ignored)', async () => {
      prisma.truck.findMany.mockResolvedValue([
        { id: 'tr1', plate: 'AB 1234-CD', isActive: true },
      ]);
      await expect(
        service.create('c1', { plate: ' ab1234cd ' }),
      ).rejects.toMatchObject({
        response: {
          code: 'TRUCK_PLATE_EXISTS',
          truck: { id: 'tr1', plate: 'AB 1234-CD', isActive: true },
        },
      });
      expect(prisma.truck.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { companyId: 'c1' } }),
      );
      expect(prisma.truck.create).not.toHaveBeenCalled();
    });

    it('reports a deactivated twin so the UI can offer to activate it', async () => {
      prisma.truck.findMany.mockResolvedValue([
        { id: 'tr2', plate: 'XY999', isActive: false },
      ]);
      const err = await service
        .create('c1', { plate: 'xy 999' })
        .catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ConflictException);
      expect((err as ConflictException).getResponse()).toMatchObject({
        truck: { id: 'tr2', isActive: false },
      });
    });

    it('stores the plate upper-case', async () => {
      prisma.truck.findMany.mockResolvedValue([]);
      await service.create('c1', { plate: ' ab 12-cd ' });
      expect(prisma.truck.create).toHaveBeenCalledWith({
        data: { plate: 'AB 12-CD', companyId: 'c1' },
      });
    });

    it('creates a truck with a new plate, trimmed', async () => {
      prisma.truck.findMany.mockResolvedValue([
        { id: 'tr1', plate: 'AB1234CD', isActive: true },
      ]);
      await service.create('c1', { plate: '  ZZ111  ' });
      expect(prisma.truck.create).toHaveBeenCalledWith({
        data: { plate: 'ZZ111', companyId: 'c1' },
      });
    });
  });

  // ─── remove (scoped soft-delete) ────────────────────────────────────────────
  describe('remove', () => {
    it('refuses to deactivate a truck outside the company', async () => {
      prisma.truck.findFirst.mockResolvedValue(null);
      await expect(service.remove('tr1', 'c1')).rejects.toBeInstanceOf(
        NotFoundException,
      );
      expect(prisma.truck.update).not.toHaveBeenCalled();
    });

    it('soft-deletes (isActive:false) an in-company truck', async () => {
      prisma.truck.findFirst.mockResolvedValue({ id: 'tr1', plate: 'AB123' });
      const res = await service.remove('tr1', 'c1');
      expect(prisma.truck.update).toHaveBeenCalledWith({
        where: { id: 'tr1' },
        data: { isActive: false },
      });
      expect(res.message).toContain('AB123');
    });
  });

  // ─── activate (now scoped — regression guard for the cross-company fix) ──────
  describe('activate', () => {
    it('refuses to reactivate a truck from another company', async () => {
      prisma.truck.findFirst.mockResolvedValue(null);
      await expect(service.activate('tr1', 'c1')).rejects.toBeInstanceOf(
        NotFoundException,
      );
      expect(prisma.truck.update).not.toHaveBeenCalled();
    });

    it('reactivates an in-company truck', async () => {
      prisma.truck.findFirst.mockResolvedValue({ id: 'tr1', plate: 'AB123' });
      const res = await service.activate('tr1', 'c1');
      expect(prisma.truck.update).toHaveBeenCalledWith({
        where: { id: 'tr1' },
        data: { isActive: true },
      });
      expect(res.message).toBe('Truck activated');
    });
  });

  // ─── createNote (scoped by findOne) ─────────────────────────────────────────
  describe('createNote', () => {
    it('refuses to add a note to a truck outside the company', async () => {
      prisma.truck.findFirst.mockResolvedValue(null);
      await expect(
        service.createNote('tr1', 'c1', 'u1', { content: 'hi' } as never),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(prisma.truckNote.create).not.toHaveBeenCalled();
    });

    it('creates a note on an in-company truck', async () => {
      prisma.truck.findFirst.mockResolvedValue({ id: 'tr1' });
      await service.createNote('tr1', 'c1', 'u1', { content: 'hi' } as never);
      expect(prisma.truckNote.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            truckId: 'tr1',
            userId: 'u1',
            content: 'hi',
          }),
        }),
      );
    });
  });

  // ─── removeNote (company-scoped) ────────────────────────────────────────────
  // Anyone in the company may delete a truck note, not only its author; a
  // note of another company looks "not found". ADMIN (companyId null) may
  // delete any.
  describe('removeNote', () => {
    const note = (companyId: string) => ({
      id: 'n1',
      userId: 'author',
      truck: { companyId },
    });

    it('404s when the note does not exist', async () => {
      prisma.truckNote.findUnique.mockResolvedValue(null);
      await expect(service.removeNote('n1', 'c1')).rejects.toBeInstanceOf(
        NotFoundException,
      );
      expect(prisma.truckNote.delete).not.toHaveBeenCalled();
    });

    it("404s for another company's note and deletes nothing", async () => {
      prisma.truckNote.findUnique.mockResolvedValue(note('c2'));
      await expect(service.removeNote('n1', 'c1')).rejects.toBeInstanceOf(
        NotFoundException,
      );
      expect(prisma.truckNote.delete).not.toHaveBeenCalled();
    });

    it('lets a colleague delete a note of the same company', async () => {
      prisma.truckNote.findUnique.mockResolvedValue(note('c1'));
      const res = await service.removeNote('n1', 'c1');
      expect(prisma.truckNote.delete).toHaveBeenCalledWith({
        where: { id: 'n1' },
      });
      expect(res.message).toBe('Note deleted');
    });

    it('lets an admin (no company) delete any note', async () => {
      prisma.truckNote.findUnique.mockResolvedValue(note('c2'));
      await service.removeNote('n1', null);
      expect(prisma.truckNote.delete).toHaveBeenCalledWith({
        where: { id: 'n1' },
      });
    });
  });

  // ─── truck notes for a DRIVER: current truck only (P1-5) ───────────────────
  describe('truck notes — driver scope', () => {
    const driver = { id: 'drvA', role: 'DRIVER' };

    it('a driver reads notes of their current truck', async () => {
      prisma.truck.findFirst.mockResolvedValue({ id: 'tr1' }); // currentDriverId match
      prisma.truckNote.findMany.mockResolvedValue([]);
      await service.getNotes('tr1', 'c1', driver);
      expect(prisma.truck.findFirst).toHaveBeenCalledWith({
        where: { id: 'tr1', currentDriverId: 'drvA' },
        select: { id: true },
      });
      expect(prisma.truckNote.findMany).toHaveBeenCalled();
    });

    it("another truck's notes are 404 for a driver", async () => {
      prisma.truck.findFirst.mockResolvedValue(null);
      await expect(service.getNotes('trOther', 'c1', driver)).rejects.toThrow(
        'errors.truckNotFound',
      );
      expect(prisma.truckNote.findMany).not.toHaveBeenCalled();
    });

    it('a driver cannot write on another truck', async () => {
      prisma.truck.findFirst.mockResolvedValue(null);
      await expect(
        service.createNote(
          'trOther',
          'c1',
          'drvA',
          { content: 'hi' } as never,
          'DRIVER',
        ),
      ).rejects.toThrow('errors.truckNotFound');
      expect(prisma.truckNote.create).not.toHaveBeenCalled();
    });

    it("a driver cannot delete a note of a truck they don't drive", async () => {
      prisma.truckNote.findUnique.mockResolvedValue({
        id: 'n1',
        truck: { companyId: 'c1', currentDriverId: 'drvB' },
      });
      await expect(
        service.removeNote('n1', 'c1', driver),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(prisma.truckNote.delete).not.toHaveBeenCalled();
    });

    it('managers are unaffected', async () => {
      prisma.truckNote.findMany.mockResolvedValue([]);
      await service.getNotes('tr1', 'c1', { id: 'm1', role: 'MANAGER' });
      expect(prisma.truck.findFirst).not.toHaveBeenCalled();
      expect(prisma.truckNote.findMany).toHaveBeenCalled();
    });
  });
});
