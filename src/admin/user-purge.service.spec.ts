import { Test } from '@nestjs/testing';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { UserPurgeService } from './user-purge.service';
import { PrismaService } from 'src/prisma/prisma.service';
import { SupabaseStorageService } from 'src/supabase-storage/supabase-storage.service';
import { MessagesGateway } from 'src/messages/messages.gateway';

// expo-server-sdk is ESM-only, pulled in transitively via the gateway import
// chain; the gateway is a useValue mock, so this stub keeps the graph parseable.
jest.mock('expo-server-sdk', () => ({
  Expo: class {
    static isExpoPushToken() {
      return true;
    }
  },
}));

type Overrides = Record<string, Record<string, unknown>>;

/** Transaction client: harmless defaults, per-op overrides, call log. */
function makeTx(overrides: Overrides = {}) {
  const calls: string[] = [];
  const tx = new Proxy(
    {},
    {
      get(_t, model: string) {
        if (model === '$executeRaw') {
          return jest.fn(() => {
            calls.push('$executeRaw');
            return Promise.resolve(0);
          });
        }
        return new Proxy(
          {},
          {
            get(_m, op: string) {
              return jest.fn(() => {
                calls.push(`${model}.${op}`);
                const o = overrides[model]?.[op];
                if (o instanceof Error) return Promise.reject(o);
                if (o !== undefined) return Promise.resolve(o);
                if (op === 'findMany') return Promise.resolve([]);
                if (op === 'findUnique') return Promise.resolve(null);
                if (op === 'count') return Promise.resolve(0);
                return Promise.resolve({ count: 1 });
              });
            },
          },
        );
      },
    },
  );
  return { tx, calls };
}

describe('UserPurgeService', () => {
  let service: UserPurgeService;
  let prisma: { user: { findUnique: jest.Mock }; $transaction: jest.Mock };
  let storage: { deleteFile: jest.Mock };
  let gateway: { disconnectSockets: jest.Mock };
  let txHandle: ReturnType<typeof makeTx>;

  const tester = {
    id: 'u-test',
    firstName: 'Test',
    lastName: 'Driver',
    role: 'DRIVER',
    isSystem: false,
    company: { id: 'c1', name: 'Real Co' },
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    txHandle = makeTx();
    prisma = {
      user: { findUnique: jest.fn().mockResolvedValue(tester) },
      $transaction: jest.fn((fn: (tx: unknown) => unknown) =>
        Promise.resolve().then(() => fn(txHandle.tx)),
      ),
    };
    storage = { deleteFile: jest.fn().mockResolvedValue(undefined) };
    gateway = { disconnectSockets: jest.fn() };

    const moduleRef = await Test.createTestingModule({
      providers: [
        UserPurgeService,
        { provide: PrismaService, useValue: prisma },
        { provide: SupabaseStorageService, useValue: storage },
        { provide: MessagesGateway, useValue: gateway },
      ],
    }).compile();
    service = moduleRef.get(UserPurgeService);
  });

  describe('gates', () => {
    it('404 for an unknown user', async () => {
      prisma.user.findUnique.mockResolvedValue(null);
      await expect(
        service.hardDelete('nope', 'admin', 'x'),
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    it('refuses a wrong name — nothing runs', async () => {
      await expect(
        service.hardDelete(tester.id, 'admin', 'Test'),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it.each([
      ['self', { ...tester }, tester.id],
      ['system account', { ...tester, isSystem: true }, 'admin'],
      ['an ADMIN', { ...tester, role: 'ADMIN' }, 'admin'],
    ])('refuses %s', async (_label, user, adminId) => {
      prisma.user.findUnique.mockResolvedValue(user);
      await expect(
        service.hardDelete(tester.id, adminId, 'Test Driver'),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('maps a leftover foreign key to 409', async () => {
      txHandle = makeTx({
        user: {
          delete: new Prisma.PrismaClientKnownRequestError('fk', {
            code: 'P2003',
            clientVersion: '5',
          }),
        },
      });
      await expect(
        service.hardDelete(tester.id, 'admin', 'Test Driver'),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(gateway.disconnectSockets).not.toHaveBeenCalled();
    });
  });

  describe('hard delete', () => {
    it('releases pointers, deletes children before parents, then the user', async () => {
      txHandle = makeTx({
        user: { findUnique: { avatarPublicId: 'avatars/t.jpg' } },
        bugReport: {
          findMany: [{ screenshots: ['bugs/1.png', 'bugs/2.png'] }],
        },
      });

      const res = await service.hardDelete(tester.id, 'admin', ' Test Driver ');

      const at = (s: string) => txHandle.calls.indexOf(s);
      const last = (s: string) => txHandle.calls.lastIndexOf(s);
      // replies to what goes are cut before anything is deleted
      expect(last('message.updateMany')).toBeLessThan(at('message.deleteMany'));
      expect(at('truck.updateMany')).toBeLessThan(at('trip.deleteMany'));
      // posts before trips, trips/groups before the person
      expect(at('message.deleteMany')).toBeLessThan(at('trip.deleteMany'));
      expect(at('groupMessage.deleteMany')).toBeLessThan(
        at('group.deleteMany'),
      );
      expect(at('trip.deleteMany')).toBeLessThan(at('user.delete'));
      expect(at('directMessage.deleteMany')).toBeLessThan(at('user.delete'));

      expect(storage.deleteFile.mock.calls.flat().sort()).toEqual(
        ['avatars/t.jpg', 'bugs/1.png', 'bugs/2.png'].sort(),
      );
      expect(gateway.disconnectSockets).toHaveBeenCalledWith(tester.id);
      expect(res).toMatchObject({ deleted: true, filesFailed: 0 });
    });
  });

  describe('preview', () => {
    it('dry-runs and rolls back, touching no storage', async () => {
      const p = await service.preview(tester.id, 'admin');
      expect(txHandle.calls).toContain('user.delete');
      expect(p.canDelete).toBe(true);
      expect(p.counts.users).toBe(1);
      expect(p.user).toMatchObject({
        name: 'Test Driver',
        company: { name: 'Real Co' },
      });
      expect(storage.deleteFile).not.toHaveBeenCalled();
      expect(gateway.disconnectSockets).not.toHaveBeenCalled();
    });

    it('shows gates without a dry run', async () => {
      prisma.user.findUnique.mockResolvedValue({ ...tester, role: 'ADMIN' });
      const p = await service.preview(tester.id, 'admin');
      expect(p.gates).toEqual(['admin']);
      expect(p.canDelete).toBe(false);
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });
  });
});
