import { Test } from '@nestjs/testing';
import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { UsersService } from './users.service';
import { PrismaService } from 'src/prisma/prisma.service';
import { SupabaseStorageService } from 'src/supabase-storage/supabase-storage.service';
import { MailService } from 'src/mail/mail.service';
import { MessagesGateway } from 'src/messages/messages.gateway';
import { PushService } from 'src/push/push.service';
import { DriverLoginNoticeService } from 'src/driver-login/driver-login-notice.service';
import { DriverTransfersService } from 'src/driver-transfers/driver-transfers.service';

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

// uuid ships ESM-only; jest doesn't transform it. Not used by the tested
// paths (activate/deactivate/upsertRating), so a plain stub suffices.
jest.mock('uuid', () => ({ v4: () => 'test-uuid' }));

const userRow = (over: Record<string, unknown> = {}) => ({
  id: 'u1',
  firstName: 'Ann',
  lastName: 'Doe',
  role: 'DRIVER',
  companyId: 'c1',
  ...over,
});

describe('UsersService', () => {
  let service: UsersService;
  let prisma: {
    user: Record<string, jest.Mock>;
    driverRating: Record<string, jest.Mock>;
    refreshToken: Record<string, jest.Mock>;
    $transaction: jest.Mock;
  };
  let transfers: { request: jest.Mock };
  let gateway: { server: { to: jest.Mock }; disconnectSockets: jest.Mock };
  let notices: { phoneChanged: jest.Mock };
  let storage: { deleteFile: jest.Mock };

  beforeEach(async () => {
    jest.clearAllMocks();

    transfers = {
      request: jest
        .fn()
        .mockResolvedValue({ pending: true, code: 'DRIVER_TRANSFER_PENDING' }),
    };

    prisma = {
      user: {
        findFirst: jest.fn(),
        findMany: jest.fn().mockResolvedValue([]),
        update: jest.fn().mockResolvedValue({}),
      },
      driverRating: { upsert: jest.fn().mockResolvedValue({ id: 'dr1' }) },
      refreshToken: { updateMany: jest.fn().mockResolvedValue({ count: 2 }) },
      $transaction: jest.fn().mockResolvedValue([]),
    };
    gateway = {
      server: { to: jest.fn().mockReturnValue({ emit: jest.fn() }) },
      disconnectSockets: jest.fn(),
    };
    notices = { phoneChanged: jest.fn().mockResolvedValue(undefined) };
    storage = { deleteFile: jest.fn().mockResolvedValue(undefined) };

    const moduleRef = await Test.createTestingModule({
      providers: [
        UsersService,
        { provide: PrismaService, useValue: prisma },
        { provide: SupabaseStorageService, useValue: storage },
        { provide: MailService, useValue: {} },
        { provide: MessagesGateway, useValue: gateway },
        { provide: PushService, useValue: {} },
        { provide: DriverTransfersService, useValue: transfers },
        { provide: DriverLoginNoticeService, useValue: notices },
      ],
    }).compile();

    service = moduleRef.get(UsersService);
  });

  const as = (role: string, id = 'req1') => ({ id, role });

  // ─── activate (company scoping + hierarchy) ─────────────────────────────────
  describe('activate', () => {
    it('throws NotFound for a user outside the company', async () => {
      prisma.user.findFirst.mockResolvedValue(null);
      await expect(
        service.activate('u1', 'c1', as('TEAMLEAD')),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(prisma.user.update).not.toHaveBeenCalled();
      expect(prisma.user.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: 'u1', companyId: 'c1' } }),
      );
    });

    it('reactivates a user ranked below the requester', async () => {
      prisma.user.findFirst.mockResolvedValue(userRow());
      await service.activate('u1', 'c1', as('MANAGER'));
      expect(prisma.user.update).toHaveBeenCalledWith({
        where: { id: 'u1' },
        data: { isActive: true },
      });
    });

    it('a MANAGER can no longer reactivate a TEAMLEAD', async () => {
      prisma.user.findFirst.mockResolvedValue(userRow({ role: 'TEAMLEAD' }));
      await expect(service.activate('u1', 'c1', as('MANAGER'))).rejects.toThrow(
        new ForbiddenException('errors.cannotManageUser'),
      );
      expect(prisma.user.update).not.toHaveBeenCalled();
    });
  });

  // ─── deactivate (hierarchy) ─────────────────────────────────────────────────
  describe('deactivate', () => {
    it('throws NotFound for an unknown / out-of-company user', async () => {
      prisma.user.findFirst.mockResolvedValue(null);
      await expect(
        service.deactivate('u1', 'c1', as('ADMIN')),
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    it('forbids a TEAMLEAD deactivating another TEAMLEAD', async () => {
      prisma.user.findFirst.mockResolvedValue(userRow({ role: 'TEAMLEAD' }));
      await expect(
        service.deactivate('u1', 'c1', as('TEAMLEAD')),
      ).rejects.toThrow(/cannotManageUser/);
      expect(prisma.user.update).not.toHaveBeenCalled();
    });

    it('forbids a manager from deactivating another manager', async () => {
      prisma.user.findFirst.mockResolvedValue(userRow({ role: 'MANAGER' }));
      await expect(
        service.deactivate('u1', 'c1', as('MANAGER')),
      ).rejects.toThrow(/cannotManageUser/);
    });

    it('protects ADMIN accounts from a TEAMLEAD', async () => {
      prisma.user.findFirst.mockResolvedValue(userRow({ role: 'ADMIN' }));
      await expect(
        service.deactivate('u1', 'c1', as('TEAMLEAD')),
      ).rejects.toThrow(/cannotManageUser/);
    });

    it('nobody deactivates themselves', async () => {
      prisma.user.findFirst.mockResolvedValue(userRow({ role: 'MANAGER' }));
      await expect(
        service.deactivate('u1', 'c1', as('ADMIN', 'u1')),
      ).rejects.toThrow(/cannotManageUser/);
    });

    it('lets an admin deactivate a manager', async () => {
      prisma.user.findFirst.mockResolvedValue(userRow({ role: 'MANAGER' }));
      await service.deactivate('u1', 'c1', as('ADMIN'));
      expect(prisma.user.update).toHaveBeenCalledWith({
        where: { id: 'u1' },
        data: { isActive: false },
      });
    });

    it('lets a manager deactivate a driver', async () => {
      prisma.user.findFirst.mockResolvedValue(userRow({ role: 'DRIVER' }));
      await service.deactivate('u1', 'c1', as('MANAGER'));
      expect(prisma.user.update).toHaveBeenCalled();
    });

    it('ends every session at once: revokes refresh tokens, drops sockets', async () => {
      prisma.user.findFirst.mockResolvedValue(userRow({ role: 'DRIVER' }));
      await service.deactivate('u1', 'c1', as('MANAGER'));
      expect(prisma.refreshToken.updateMany).toHaveBeenCalledWith({
        where: { userId: 'u1', expiresAt: { gt: expect.any(Date) } },
        data: { revokedAt: expect.any(Date), expiresAt: expect.any(Date) },
      });
      expect(prisma.$transaction).toHaveBeenCalled();
      expect(gateway.disconnectSockets).toHaveBeenCalledWith('u1');
    });

    it('leaves sessions alone when refused', async () => {
      prisma.user.findFirst.mockResolvedValue(userRow({ role: 'TEAMLEAD' }));
      await service.deactivate('u1', 'c1', as('MANAGER')).catch(() => {});
      expect(prisma.refreshToken.updateMany).not.toHaveBeenCalled();
      expect(gateway.disconnectSockets).not.toHaveBeenCalled();
    });
  });

  // ─── PATCH /users/:id: hierarchy for every requester × target ──────────────
  describe('updateDriver — role hierarchy', () => {
    const ROLES = ['DRIVER', 'MANAGER', 'TEAMLEAD', 'ADMIN'];
    const RANK: Record<string, number> = {
      DRIVER: 0,
      MANAGER: 1,
      TEAMLEAD: 2,
      ADMIN: 3,
    };
    const cases = ROLES.filter((r) => r !== 'DRIVER').flatMap((req) =>
      ROLES.map((target) => [req, target] as const),
    );

    beforeEach(() => {
      prisma.user.update.mockResolvedValue({ id: 'u1', companyId: 'c1' });
      prisma.user.findUnique = jest.fn().mockResolvedValue(null);
    });

    it.each(cases)('%s editing a %s', async (req, target) => {
      prisma.user.findFirst.mockResolvedValue(userRow({ role: target }));
      const allowed =
        target === 'ADMIN' ? req === 'ADMIN' : RANK[req] > RANK[target];
      const call = service.updateDriver(
        'u1',
        'c1',
        { firstName: 'X' },
        as(req, 'other'),
      );
      if (allowed) {
        await expect(call).resolves.toBeDefined();
        expect(prisma.user.update).toHaveBeenCalled();
      } else {
        await expect(call).rejects.toThrow(
          new ForbiddenException('errors.cannotManageUser'),
        );
        expect(prisma.user.update).not.toHaveBeenCalled();
      }
    });

    it('editing yourself through /users/:id is refused (use /users/me)', async () => {
      prisma.user.findFirst.mockResolvedValue(userRow({ role: 'MANAGER' }));
      await expect(
        service.updateDriver(
          'u1',
          'c1',
          { firstName: 'X' },
          as('MANAGER', 'u1'),
        ),
      ).rejects.toThrow(/cannotManageUser/);
    });
  });

  // ─── PATCH /users/:id phone: validated + driver told about the change ──────
  describe('updateDriver phone', () => {
    beforeEach(() => {
      prisma.user.update.mockResolvedValue({ id: 'u1', companyId: 'c1' });
      prisma.user.findUnique = jest.fn().mockResolvedValue(null);
    });

    it('tells the driver when a manager changes their phone', async () => {
      prisma.user.findFirst.mockResolvedValue(
        userRow({ phone: '+380971234567' }),
      );
      await service.updateDriver(
        'u1',
        'c1',
        { phone: '+48500111222' },
        as('MANAGER', 'm1'),
      );
      expect(notices.phoneChanged).toHaveBeenCalledWith(
        'u1',
        'm1',
        '+48500111222',
      );
    });

    it('stays quiet when the phone did not change', async () => {
      prisma.user.findFirst.mockResolvedValue(
        userRow({ phone: '+380971234567' }),
      );
      await service.updateDriver(
        'u1',
        'c1',
        { phone: '+380971234567' },
        as('MANAGER', 'm1'),
      );
      expect(notices.phoneChanged).not.toHaveBeenCalled();
    });

    it("stays quiet for a manager's phone (changed by their team lead)", async () => {
      prisma.user.findFirst.mockResolvedValue(
        userRow({ role: 'MANAGER', phone: '+380971234567' }),
      );
      await service.updateDriver(
        'u1',
        'c1',
        { phone: '+48500111222' },
        as('TEAMLEAD', 't1'),
      );
      expect(notices.phoneChanged).not.toHaveBeenCalled();
    });

    it('rejects a malformed phone with the driver-creation rule', async () => {
      prisma.user.findFirst.mockResolvedValue(userRow());
      await expect(
        service.updateDriver('u1', 'c1', { phone: 'call me' }, as('MANAGER')),
      ).rejects.toThrow(new BadRequestException('errors.phoneFormat'));
      expect(prisma.user.update).not.toHaveBeenCalled();
    });

    it('stores the canonical form (spaces / dashes stripped)', async () => {
      prisma.user.findFirst.mockResolvedValue(userRow());
      await service.updateDriver(
        'u1',
        'c1',
        { phone: '+48 500-111-222' },
        as('MANAGER'),
      );
      expect(prisma.user.update.mock.calls[0][0].data.phone).toBe(
        '+48500111222',
      );
    });

    it('refuses a number that already signs someone else in', async () => {
      prisma.user.findFirst.mockResolvedValue(userRow());
      prisma.user.findUnique = jest
        .fn()
        .mockResolvedValue({ id: 'someoneElse' });
      await expect(
        service.updateDriver(
          'u1',
          'c1',
          { phone: '+48500111222' },
          as('MANAGER'),
        ),
      ).rejects.toThrow(/phoneUsedUser/);
    });
  });

  // ─── createDriver: one answer for every phone (P1-6) ──────────────────────
  describe('createDriver — the answer never depends on who owns the number', () => {
    const dto = { firstName: 'Ivan', phone: '+380971234567' };
    const person = (over: Record<string, unknown>) => ({
      id: 'x',
      role: 'DRIVER',
      companyId: 'cB',
      firstName: 'Ivan',
      lastName: 'Kovalenko',
      phone: '+380971234567',
      language: 'UK',
      ...over,
    });
    const OK = { ok: true };

    beforeEach(() => {
      prisma.user.create = jest.fn().mockResolvedValue({ id: 'new' });
    });

    it('an unknown number: the driver is created, answer { ok: true }', async () => {
      prisma.user.findUnique = jest.fn().mockResolvedValue(null);
      await expect(
        service.createDriver('cA', 'mgrA', dto as never),
      ).resolves.toEqual(OK);
      expect(prisma.user.create).toHaveBeenCalled();
      expect(transfers.request).not.toHaveBeenCalled();
    });

    it('a driver of another company: consent SMS, the SAME answer, nobody moved', async () => {
      const other = person({});
      prisma.user.findUnique = jest.fn().mockResolvedValue(other);
      await expect(
        service.createDriver('cA', 'mgrA', dto as never),
      ).resolves.toEqual(OK);
      expect(transfers.request).toHaveBeenCalledWith(other, 'cA', 'mgrA');
      expect(prisma.user.create).not.toHaveBeenCalled();
      expect(prisma.user.update).not.toHaveBeenCalled();
    });

    it('confirmTransfer (sent by older apps) changes nothing', async () => {
      prisma.user.findUnique = jest.fn().mockResolvedValue(person({}));
      await expect(
        service.createDriver('cA', 'mgrA', {
          ...dto,
          confirmTransfer: true,
        } as never),
      ).resolves.toEqual(OK);
    });

    it('a manager / admin of another company: the same answer, nothing happens', async () => {
      prisma.user.findUnique = jest
        .fn()
        .mockResolvedValue(person({ role: 'MANAGER' }));
      await expect(
        service.createDriver('cA', 'mgrA', dto as never),
      ).resolves.toEqual(OK);
      expect(transfers.request).not.toHaveBeenCalled();
      expect(prisma.user.create).not.toHaveBeenCalled();
    });

    it('never says whose number it is: no 409, no name, no initials', async () => {
      for (const existing of [person({}), person({ role: 'TEAMLEAD' }), null]) {
        prisma.user.findUnique = jest.fn().mockResolvedValue(existing);
        const res = await service.createDriver('cA', 'mgrA', dto as never);
        expect(JSON.stringify(res)).toBe(JSON.stringify(OK));
      }
    });

    it("the caller's own company still gets a plain 'already exists'", async () => {
      prisma.user.findUnique = jest
        .fn()
        .mockResolvedValue(person({ companyId: 'cA' }));
      await expect(
        service.createDriver('cA', 'mgrA', dto as never),
      ).rejects.toThrow(/phoneUsedDriver/);
      prisma.user.findUnique = jest
        .fn()
        .mockResolvedValue(person({ companyId: 'cA', role: 'MANAGER' }));
      await expect(
        service.createDriver('cA', 'mgrA', dto as never),
      ).rejects.toThrow(/phoneUsedUser/);
    });
  });

  // ─── one first + last name per company ──────────────────────────────────────
  describe('duplicate first + last name', () => {
    const ivan = (over: Record<string, unknown> = {}) => ({
      id: 'old',
      firstName: 'Ivan',
      lastName: 'Petrenko',
      isActive: true,
      ...over,
    });

    beforeEach(() => {
      prisma.user.create = jest.fn().mockResolvedValue({ id: 'new' });
      prisma.user.findUnique = jest.fn().mockResolvedValue(null);
    });

    it('createDriver refuses a name the company has (case / spaces ignored)', async () => {
      prisma.user.findMany.mockResolvedValue([ivan()]);
      await expect(
        service.createDriver('cA', 'mgrA', {
          firstName: '  ivan ',
          lastName: 'PETRENKO',
          phone: '+380971234567',
        } as never),
      ).rejects.toThrow(/errors\.userNameExists$/);
      expect(prisma.user.create).not.toHaveBeenCalled();
      expect(prisma.user.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { companyId: 'cA', deletedAt: null, isSystem: false },
        }),
      );
    });

    it('says when the twin is deactivated', async () => {
      prisma.user.findMany.mockResolvedValue([ivan({ isActive: false })]);
      await expect(
        service.createDriver('cA', 'mgrA', {
          firstName: 'Ivan',
          lastName: 'Petrenko',
          phone: '+380971234567',
        } as never),
      ).rejects.toThrow(/userNameExistsInactive/);
    });

    it('createManager refuses a name a driver already has', async () => {
      prisma.user.findMany.mockResolvedValue([ivan()]);
      await expect(
        service.createManager('cA', 'tl1', {
          email: 'i@x.eu',
          phone: '+380971234567',
          firstName: 'Ivan',
          lastName: 'Petrenko',
        } as never),
      ).rejects.toThrow(/userNameExists/);
      expect(prisma.user.create).not.toHaveBeenCalled();
    });

    it('a different last name (or none) is a different person', async () => {
      prisma.user.findMany.mockResolvedValue([ivan()]);
      await expect(
        service.createDriver('cA', 'mgrA', {
          firstName: 'Ivan',
          phone: '+380971234567',
        } as never),
      ).resolves.toEqual({ ok: true });
      await expect(
        service.createDriver('cA', 'mgrA', {
          firstName: 'Ivan',
          lastName: 'Kovalenko',
          phone: '+380971234568',
        } as never),
      ).resolves.toEqual({ ok: true });
    });

    it('updateDriver refuses a rename onto someone else, ignoring the driver itself', async () => {
      prisma.user.findFirst.mockResolvedValue(userRow());
      prisma.user.findMany.mockResolvedValue([ivan()]);
      await expect(
        service.updateDriver(
          'u1',
          'c1',
          { firstName: 'Ivan', lastName: 'Petrenko' },
          as('MANAGER', 'm1'),
        ),
      ).rejects.toThrow(/userNameExists/);
      expect(prisma.user.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ id: { not: 'u1' } }),
        }),
      );
      expect(prisma.user.update).not.toHaveBeenCalled();
    });

    // Clients resend the whole form: an old namesake must not block a new phone.
    it('an unchanged name never blocks a phone change, even with a namesake', async () => {
      const me = userRow({ firstName: 'Ivan', lastName: 'Petrenko' });
      const dto = {
        firstName: 'Ivan',
        lastName: 'Petrenko',
        phone: '+48500111222',
      };
      prisma.user.findMany.mockResolvedValue([ivan()]);

      prisma.user.findUnique = jest.fn().mockResolvedValue(me);
      await service.updateMe('u1', { ...dto });
      expect(prisma.user.update.mock.calls[0][0].data.phone).toBe(dto.phone);

      prisma.user.update.mockClear();
      prisma.user.findFirst.mockResolvedValue(me);
      prisma.user.findUnique = jest.fn().mockResolvedValue(null);
      await service.updateDriver('u1', 'c1', { ...dto }, as('MANAGER', 'm1'));
      expect(prisma.user.update.mock.calls[0][0].data.phone).toBe(dto.phone);
    });

    it('updateMe refuses a rename onto a colleague', async () => {
      prisma.user.findUnique = jest.fn().mockResolvedValue({
        companyId: 'c1',
        firstName: 'Ann',
        lastName: 'Doe',
      });
      prisma.user.findMany.mockResolvedValue([ivan()]);
      await expect(
        service.updateMe('u1', { firstName: 'Ivan', lastName: 'Petrenko' }),
      ).rejects.toThrow(/userNameExists/);
      expect(prisma.user.update).not.toHaveBeenCalled();
    });
  });

  // ─── what a DRIVER sees of colleagues (P1-5) ────────────────────────────────
  describe('directory as a driver', () => {
    const driver = { id: 'drvA', role: 'DRIVER' };
    const base = {
      isSystem: false,
      lastName: null,
      avatar: null,
      status: 'ONLINE',
      statusUntil: null,
      lastSeenAt: null,
      isActive: true,
    };

    beforeEach(() => {
      prisma.user.findMany = jest.fn().mockResolvedValue([
        {
          ...base,
          id: 'drvB',
          firstName: 'Bob',
          role: 'DRIVER',
          email: 'bob@x.eu',
          phone: '+48500111222',
          currentTruck: { id: 'tr2', plate: 'WX 123' },
        },
        {
          ...base,
          id: 'm1',
          firstName: 'Mia',
          role: 'MANAGER',
          email: 'mia@x.eu',
          phone: '+48500333444',
          currentTruck: null,
        },
      ]);
    });

    it('other drivers: name, avatar, presence, truck plate — no phone, no email', async () => {
      const list = await service.getCompanyUsers('c1', driver);
      const bob = list.find((u) => u.id === 'drvB')!;
      expect(bob).toEqual(
        expect.objectContaining({
          firstName: 'Bob',
          role: 'DRIVER',
          status: 'ONLINE',
          phone: null,
          email: null,
          currentTruck: { id: 'tr2', plate: 'WX 123' },
        }),
      );
      // Nothing beyond the minimal set (no ratings, manager, language, …).
      expect(Object.keys(bob).sort()).toEqual(
        [
          'avatar',
          'currentTruck',
          'email',
          'firstName',
          'id',
          'isActive',
          'isSystem',
          'lastName',
          'lastSeenAt',
          'phone',
          'role',
          'status',
          'statusUntil',
        ].sort(),
      );
      // The query itself never asks for team / rating data.
      const select = prisma.user.findMany.mock.calls[0][0].select;
      expect(select.ratingsReceived).toBeUndefined();
      expect(select.manager).toBeUndefined();
    });

    it('staff keep their contacts (drivers call dispatch from the app)', async () => {
      const list = await service.getCompanyUsers('c1', driver);
      expect(list.find((u) => u.id === 'm1')).toEqual(
        expect.objectContaining({ phone: '+48500333444', email: 'mia@x.eu' }),
      );
    });

    it('GET /users/:id of another driver: minimal fields only', async () => {
      prisma.user.findFirst.mockResolvedValue({
        ...base,
        id: 'drvB',
        firstName: 'Bob',
        role: 'DRIVER',
        email: 'bob@x.eu',
        phone: '+48500111222',
        language: 'PL',
        teamlead: null,
        managerRatingsReceived: [],
      });
      const bob = (await service.getUserById('drvB', 'c1', driver)) as Record<
        string,
        unknown
      >;
      expect(bob.phone).toBeUndefined();
      expect(bob.email).toBeUndefined();
      expect(bob.language).toBeUndefined();
      expect(bob.firstName).toBe('Bob');
    });

    it('GET /users/:id of their manager: the contact card "My manager" shows', async () => {
      prisma.user.findFirst.mockResolvedValue({
        ...base,
        id: 'm1',
        firstName: 'Mia',
        role: 'MANAGER',
        email: 'mia@x.eu',
        phone: '+48500333444',
        language: 'UK',
        teamlead: { id: 't1', firstName: 'Tom', lastName: null },
        managerRatingsReceived: [{ score: 4 }, { score: 5 }],
      });
      const mia = (await service.getUserById('m1', 'c1', driver)) as Record<
        string,
        unknown
      >;
      expect(mia).toEqual(
        expect.objectContaining({
          phone: '+48500333444',
          email: 'mia@x.eu',
          managerAverageRating: 4.5,
          managerRatingCount: 2,
        }),
      );
      expect(mia.drivers).toBeUndefined();
      expect(mia.assignedTrucks).toBeUndefined();
    });

    it('managers are unaffected: the full directory query', async () => {
      prisma.user.findMany.mockResolvedValue([]);
      await service.getCompanyUsers('c1', { id: 'm1', role: 'MANAGER' });
      const select = prisma.user.findMany.mock.calls[0][0].select;
      expect(select.email).toBe(true);
      expect(select.phone).toBe(true);
      expect(select.ratingsReceived).toBeDefined();
    });
  });

  // ─── getUserById (company scoping) ──────────────────────────────────────────
  describe('getUserById', () => {
    it('404s a non-admin user of another company', async () => {
      prisma.user.findFirst.mockResolvedValue(null);
      await expect(service.getUserById('uB', 'cA')).rejects.toBeInstanceOf(
        NotFoundException,
      );
      expect(prisma.user.findFirst.mock.calls[0][0].where).toEqual({
        id: 'uB',
        companyId: 'cA',
      });
    });

    it('returns only a public card for a platform ADMIN of another company', async () => {
      prisma.user.findFirst
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({ id: 'adm', firstName: 'Ops', role: 'ADMIN' });
      await expect(service.getUserById('adm', 'cA')).resolves.toEqual({
        id: 'adm',
        firstName: 'Ops',
        role: 'ADMIN',
      });
      const select = prisma.user.findFirst.mock.calls[1][0].select;
      expect(select.email).toBeUndefined();
      expect(select.phone).toBeUndefined();
    });
  });

  // ─── upsertRating (idempotent per rater, defaults) ──────────────────────────
  describe('upsertRating', () => {
    it('upserts keyed on (driver, rater) and defaults anonymous to false', async () => {
      prisma.user.findFirst.mockResolvedValue({ id: 'd1' });
      await service.upsertRating('d1', 'r1', 'c1', 5, 'great');
      expect(prisma.driverRating.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { driverId_ratedById: { driverId: 'd1', ratedById: 'r1' } },
          create: expect.objectContaining({
            driverId: 'd1',
            ratedById: 'r1',
            score: 5,
            comment: 'great',
            anonymous: false,
          }),
          update: expect.objectContaining({ score: 5, anonymous: false }),
        }),
      );
    });
  });

  // ─── account deletion removes the avatar file (audit §7 / P1-11) ───────────
  describe('deleteOwnAccount — avatar file', () => {
    beforeEach(() => {
      prisma.user.findUnique = jest
        .fn()
        .mockResolvedValue(
          userRow({ role: 'DRIVER', avatarPublicId: 'avatars/me.jpg' }),
        );
      const many = () => ({ deleteMany: jest.fn(), updateMany: jest.fn() });
      Object.assign(prisma, {
        truck: many(),
        pushToken: many(),
        otpCode: many(),
        passwordResetToken: many(),
        driverPosition: many(),
      });
      prisma.refreshToken.deleteMany = jest.fn();
    });

    it('deletes the avatar from storage', async () => {
      await service.deleteOwnAccount('u1');
      expect(storage.deleteFile).toHaveBeenCalledWith('avatars/me.jpg');
    });

    it('a storage failure does not undo the deletion', async () => {
      storage.deleteFile.mockRejectedValue(new Error('storage down'));
      await expect(service.deleteOwnAccount('u1')).resolves.toEqual({
        message: 'Account deleted',
      });
    });
  });
});
