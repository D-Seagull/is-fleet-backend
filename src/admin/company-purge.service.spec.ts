import { Test } from '@nestjs/testing';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { CompanyPurgeService } from './company-purge.service';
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

/**
 * A transaction client where every model op resolves to something harmless
 * (counts 0, deleteMany {count: 1}, findMany []), unless overridden per
 * model/op. Records every call so the test can assert on the order.
 */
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

describe('CompanyPurgeService', () => {
  let service: CompanyPurgeService;
  let prisma: Record<string, any>;
  let storage: { deleteFile: jest.Mock };
  let gateway: { disconnectSockets: jest.Mock };
  let txHandle: ReturnType<typeof makeTx>;

  const demo = { id: 'c-demo', name: 'Demo Trans', isActive: false };

  beforeEach(async () => {
    jest.clearAllMocks();
    txHandle = makeTx();
    prisma = {
      company: { findUnique: jest.fn().mockResolvedValue(demo) },
      user: {
        // the admin lives in another company
        findUnique: jest.fn().mockResolvedValue({ companyId: 'c-admin' }),
        count: jest.fn().mockResolvedValue(0),
        findMany: jest.fn().mockResolvedValue([{ id: 'u1' }, { id: 'u2' }]),
      },
      truck: { count: jest.fn().mockResolvedValue(0) },
      trip: { count: jest.fn().mockResolvedValue(0) },
      group: { count: jest.fn().mockResolvedValue(0) },
      directMessage: { count: jest.fn().mockResolvedValue(3) },
      $transaction: jest.fn((fn: (tx: unknown) => unknown) =>
        Promise.resolve().then(() => fn(txHandle.tx)),
      ),
    };
    // crossLinks() runs on the client itself in preview: give every model a
    // count of 0 by default.
    for (const m of [
      'tripChatSession',
      'message',
      'tripDocument',
      'tripComment',
      'tripFinance',
      'tripOrderFile',
      'groupMessage',
      'groupMessageDocument',
      'alarm',
      'announcement',
      'announcementDraft',
      'advanceRequest',
    ]) {
      prisma[m] = { count: jest.fn().mockResolvedValue(0) };
    }
    storage = { deleteFile: jest.fn().mockResolvedValue(undefined) };
    gateway = { disconnectSockets: jest.fn() };

    const moduleRef = await Test.createTestingModule({
      providers: [
        CompanyPurgeService,
        { provide: PrismaService, useValue: prisma },
        { provide: SupabaseStorageService, useValue: storage },
        { provide: MessagesGateway, useValue: gateway },
      ],
    }).compile();
    service = moduleRef.get(CompanyPurgeService);
  });

  describe('hardDelete gates', () => {
    it('404 for an unknown company', async () => {
      prisma.company.findUnique.mockResolvedValue(null);
      await expect(
        service.hardDelete('nope', 'admin', 'x'),
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    it('refuses when the typed name does not match — nothing runs', async () => {
      await expect(
        service.hardDelete(demo.id, 'admin', 'Demo'),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('refuses an active company', async () => {
      prisma.company.findUnique.mockResolvedValue({ ...demo, isActive: true });
      await expect(
        service.hardDelete(demo.id, 'admin', demo.name),
      ).rejects.toThrow('errors.companyMustBeDeactivated');
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it("refuses the admin's own company", async () => {
      prisma.user.findUnique.mockResolvedValue({ companyId: demo.id });
      await expect(
        service.hardDelete(demo.id, 'admin', demo.name),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('refuses a company holding an ADMIN or the system account', async () => {
      prisma.user.count.mockResolvedValue(1);
      await expect(
        service.hardDelete(demo.id, 'admin', demo.name),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('blocks (409) when other companies records point at its users', async () => {
      txHandle = makeTx({ trip: { count: 2 } });
      await expect(
        service.hardDelete(demo.id, 'admin', demo.name),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(txHandle.calls).not.toContain('company.delete');
    });
  });

  describe('hardDelete happy path', () => {
    it('deletes leaf → root, then removes files and drops sockets', async () => {
      txHandle = makeTx({
        company: { findUnique: { logoPublicId: 'logos/c.png' } },
        user: {
          findMany: [
            { avatarPublicId: 'avatars/u1.jpg' },
            { avatarPublicId: null },
          ],
        },
        tripDocument: {
          findMany: [
            {
              fileUrl: 'docs/a.pdf',
              publicId: 'docs/a.pdf',
              thumbPath: 'docs/a_t.jpg',
            },
            {
              fileUrl: 'https://legacy.example/old.pdf',
              publicId: null,
              thumbPath: null,
            },
          ],
        },
      });

      const res = await service.hardDelete(demo.id, 'admin', '  Demo Trans ');

      const order = txHandle.calls;
      const at = (s: string) => order.indexOf(s);
      // children before parents
      expect(at('message.deleteMany')).toBeLessThan(at('trip.deleteMany'));
      expect(at('trip.deleteMany')).toBeLessThan(at('truck.deleteMany'));
      expect(at('groupMessage.deleteMany')).toBeLessThan(
        at('group.deleteMany'),
      );
      expect(at('directMessage.deleteMany')).toBeLessThan(
        at('user.deleteMany'),
      );
      expect(at('user.deleteMany')).toBeLessThan(at('company.delete'));
      // cycles broken before any delete
      expect(at('truck.updateMany')).toBeLessThan(at('message.deleteMany'));

      // unique storage keys only; the legacy full URL is skipped
      const paths = storage.deleteFile.mock.calls.flat();
      expect(paths.sort()).toEqual(
        ['avatars/u1.jpg', 'docs/a.pdf', 'docs/a_t.jpg', 'logos/c.png'].sort(),
      );
      expect(gateway.disconnectSockets).toHaveBeenCalledWith('u1');
      expect(gateway.disconnectSockets).toHaveBeenCalledWith('u2');
      expect(res).toMatchObject({ deleted: true, filesFailed: 0 });
    });

    it('reports storage failures without undoing the delete', async () => {
      txHandle = makeTx({
        company: { findUnique: { logoPublicId: 'logos/c.png' } },
      });
      storage.deleteFile.mockRejectedValue(new Error('storage down'));
      const res = await service.hardDelete(demo.id, 'admin', demo.name);
      expect(res).toMatchObject({ deleted: true, filesFailed: 1 });
      expect(txHandle.calls).toContain('company.delete');
    });
  });

  describe('preview', () => {
    it('shows gates and skips the dry run for an active company', async () => {
      prisma.company.findUnique.mockResolvedValue({ ...demo, isActive: true });
      const p = await service.preview(demo.id, 'admin');
      expect(p.gates).toEqual(['active']);
      expect(p.canDelete).toBe(false);
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('runs a rolled-back dry run and returns its counts', async () => {
      const p = await service.preview(demo.id, 'admin');
      expect(prisma.$transaction).toHaveBeenCalledTimes(1);
      // the dry run went all the way to the company row…
      expect(txHandle.calls).toContain('company.delete');
      // …and its counts came back although the transaction was rolled back
      expect(p.counts.users).toBe(1);
      expect(p.canDelete).toBe(true);
      expect(p.crossCompanyDms).toBe(3);
      expect(storage.deleteFile).not.toHaveBeenCalled();
    });
  });
});
