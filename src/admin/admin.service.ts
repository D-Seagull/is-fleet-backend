import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from 'src/prisma/prisma.service';
import { MailService } from 'src/mail/mail.service';
import { MessagesGateway } from 'src/messages/messages.gateway';
import { CreateCompanyDto } from './dto/create-company.dto';
import { v4 as uuidv4 } from 'uuid';
import { Prisma } from '@prisma/client';
import { UpdateBillingDto } from './dto/update-billing.dto';

/** A code issued and not used within this many minutes counts as "didn't arrive". */
const NOT_USED_MINUTES = 10;

@Injectable()
export class AdminService {
  constructor(
    private prisma: PrismaService,
    private mail: MailService,
    private gateway: MessagesGateway,
  ) {}

  async createCompany(dto: CreateCompanyDto) {
    const inviteToken = uuidv4();
    const inviteExpiry = new Date();
    inviteExpiry.setDate(inviteExpiry.getDate() + 7); //токен дійсний 7 днів

    const existing = await this.prisma.company.findFirst({
      where: {
        name: dto.name,
      },
    });

    if (existing) throw new BadRequestException('errors.companyExists');

    const company = await this.prisma.company.create({
      data: {
        name: dto.name,
        inviteToken,
        inviteExpiry,
        inviteEmail: dto.email,
      },
    });

    const inviteLink = `${process.env.FRONTEND_URL}/register?token=${inviteToken}`;

    await this.mail.sendCompanyInvite(dto.email, dto.name, inviteLink);

    return {
      company,
      inviteLink,
    };
  }

  /**
   * Resolve the admin's own companyId from the DB. The global AdminInterceptor
   * scrubs `request.user.companyId` to `null` on admin requests (so admins
   * aren't scoped to a single tenant elsewhere), so we can't rely on
   * `@GetUser('companyId')` here — we look it up by admin's userId instead.
   */
  private async getAdminCompanyId(
    adminId: string,
  ): Promise<string | undefined> {
    if (!adminId) return undefined;
    const admin = await this.prisma.user.findUnique({
      where: { id: adminId },
      select: { companyId: true },
    });
    return admin?.companyId ?? undefined;
  }

  async findAllCompanies(adminId?: string) {
    const excludeCompanyId = adminId
      ? await this.getAdminCompanyId(adminId)
      : undefined;
    return this.prisma.company.findMany({
      where: excludeCompanyId ? { NOT: { id: excludeCompanyId } } : undefined,
      include: {
        _count: {
          select: {
            users: true,
          },
        },
      },
    });
  }

  async getStats(adminId?: string) {
    const excludeCompanyId = adminId
      ? await this.getAdminCompanyId(adminId)
      : undefined;
    const activeTripStatuses = [
      'ASSIGNED',
      'ACCEPTED',
      'ON_WAY',
      'ON_SITE',
      'LOADED',
    ] as const;

    // "Online" = a live socket right now, NOT the stored `User.status` (which
    // defaults to ONLINE and is never flipped to OFFLINE on disconnect, so a
    // status-based count reads as "almost everyone").
    const onlineIds = await this.gateway.getOnlineUserIds();

    const [
      companiesTotal,
      companiesActive,
      usersTotal,
      admins,
      teamleads,
      managers,
      drivers,
      driversOnline,
      managersOnline,
      activeTrips,
      recentCompanies,
    ] = await Promise.all([
      this.prisma.company.count({
        where: excludeCompanyId ? { NOT: { id: excludeCompanyId } } : undefined,
      }),
      this.prisma.company.count({
        where: {
          isActive: true,
          ...(excludeCompanyId ? { NOT: { id: excludeCompanyId } } : {}),
        },
      }),
      this.prisma.user.count({
        where: {
          isActive: true,
          ...(excludeCompanyId ? { NOT: { companyId: excludeCompanyId } } : {}),
        },
      }),
      this.prisma.user.count({
        where: {
          role: 'ADMIN',
          isActive: true,
          ...(excludeCompanyId ? { NOT: { companyId: excludeCompanyId } } : {}),
        },
      }),
      this.prisma.user.count({
        where: {
          role: 'TEAMLEAD',
          isActive: true,
          ...(excludeCompanyId ? { NOT: { companyId: excludeCompanyId } } : {}),
        },
      }),
      this.prisma.user.count({
        where: {
          role: 'MANAGER',
          isActive: true,
          ...(excludeCompanyId ? { NOT: { companyId: excludeCompanyId } } : {}),
        },
      }),
      this.prisma.user.count({
        where: {
          role: 'DRIVER',
          isActive: true,
          ...(excludeCompanyId ? { NOT: { companyId: excludeCompanyId } } : {}),
        },
      }),
      this.prisma.user.count({
        where: {
          role: 'DRIVER',
          id: { in: onlineIds },
          isActive: true,
          ...(excludeCompanyId ? { NOT: { companyId: excludeCompanyId } } : {}),
        },
      }),
      this.prisma.user.count({
        where: {
          role: { in: ['MANAGER', 'TEAMLEAD'] },
          id: { in: onlineIds },
          isActive: true,
          ...(excludeCompanyId ? { NOT: { companyId: excludeCompanyId } } : {}),
        },
      }),
      this.prisma.trip.count({
        where: {
          deletedAt: null,
          status: { in: [...activeTripStatuses] },
          ...(excludeCompanyId ? { NOT: { companyId: excludeCompanyId } } : {}),
        },
      }),
      this.prisma.company.findMany({
        where: excludeCompanyId ? { NOT: { id: excludeCompanyId } } : undefined,
        orderBy: { createdAt: 'desc' },
        take: 5,
        select: {
          id: true,
          name: true,
          createdAt: true,
          isActive: true,
          inviteExpiry: true,
          _count: { select: { users: true } },
        },
      }),
    ]);

    return {
      companies: {
        total: companiesTotal,
        active: companiesActive,
        deactivated: companiesTotal - companiesActive,
      },
      users: {
        total: usersTotal,
        byRole: {
          ADMIN: admins,
          TEAMLEAD: teamleads,
          MANAGER: managers,
          DRIVER: drivers,
        },
      },
      onlineNow: { drivers: driversOnline, managers: managersOnline },
      activeTrips,
      recentCompanies: recentCompanies.map((c) => ({
        id: c.id,
        name: c.name,
        createdAt: c.createdAt,
        isActive: c.isActive,
        usersCount: c._count.users,
        awaitingInvite: c._count.users === 0,
      })),
    };
  }

  async findCompanyById(id: string, adminId?: string) {
    const excludeCompanyId = adminId
      ? await this.getAdminCompanyId(adminId)
      : undefined;
    if (excludeCompanyId && id === excludeCompanyId) {
      throw new NotFoundException('errors.companyNotFound');
    }
    const company = await this.prisma.company.findUnique({
      where: { id },
      select: {
        id: true,
        name: true,
        createdAt: true,
        isActive: true,
        logo: true,
        accountingEmail: true,
        hrEmail: true,
        directorEmail: true,
        inviteToken: true,
        inviteExpiry: true,
      },
    });
    if (!company) throw new NotFoundException('errors.companyNotFound');

    const activeTripStatuses = [
      'ASSIGNED',
      'ACCEPTED',
      'ON_WAY',
      'ON_SITE',
      'LOADED',
    ] as const;

    const monthAgo = new Date();
    monthAgo.setDate(monthAgo.getDate() - 30);

    // Live sockets, not the stored `User.status` (see getStats note).
    const onlineIds = await this.gateway.getOnlineUserIds();

    const [
      admins,
      teamleads,
      managers,
      drivers,
      driversOnline,
      managersOnline,
      trucksTotal,
      trucksActive,
      activeTrips,
      tripsThisMonth,
      pushCoverage,
      users,
    ] = await Promise.all([
      this.prisma.user.count({
        where: { companyId: id, role: 'ADMIN', isActive: true },
      }),
      this.prisma.user.count({
        where: { companyId: id, role: 'TEAMLEAD', isActive: true },
      }),
      this.prisma.user.count({
        where: { companyId: id, role: 'MANAGER', isActive: true },
      }),
      this.prisma.user.count({
        where: { companyId: id, role: 'DRIVER', isActive: true },
      }),
      this.prisma.user.count({
        where: {
          companyId: id,
          role: 'DRIVER',
          id: { in: onlineIds },
          isActive: true,
        },
      }),
      this.prisma.user.count({
        where: {
          companyId: id,
          role: { in: ['MANAGER', 'TEAMLEAD'] },
          id: { in: onlineIds },
          isActive: true,
        },
      }),
      this.prisma.truck.count({ where: { companyId: id } }),
      this.prisma.truck.count({ where: { companyId: id, isActive: true } }),
      this.prisma.trip.count({
        where: {
          companyId: id,
          deletedAt: null,
          status: { in: [...activeTripStatuses] },
        },
      }),
      this.prisma.trip.count({
        where: { companyId: id, deletedAt: null, createdAt: { gte: monthAgo } },
      }),
      this.prisma.user.count({
        where: { companyId: id, isActive: true, pushTokens: { some: {} } },
      }),
      this.prisma.user.findMany({
        where: { companyId: id, isActive: true },
        orderBy: [{ role: 'asc' }, { firstName: 'asc' }],
        select: {
          id: true,
          firstName: true,
          lastName: true,
          email: true,
          phone: true,
          role: true,
          status: true,
          statusUntil: true,
          lastSeenAt: true,
          avatar: true,
          createdAt: true,
        },
      }),
    ]);

    const usersTotal = admins + teamleads + managers + drivers;

    // Real presence = a live socket, not the stored `User.status` (which
    // defaults to ONLINE and never flips to OFFLINE on disconnect). The client
    // feeds `isOnline` into resolveDisplayStatus so the dots are truthful.
    const onlineSet = new Set(onlineIds);

    return {
      ...company,
      counts: {
        usersTotal,
        usersByRole: {
          ADMIN: admins,
          TEAMLEAD: teamleads,
          MANAGER: managers,
          DRIVER: drivers,
        },
        onlineNow: { drivers: driversOnline, managers: managersOnline },
        trucks: { total: trucksTotal, active: trucksActive },
        trips: { active: activeTrips, thisMonth: tripsThisMonth },
        pushCoverage: { withToken: pushCoverage, outOf: usersTotal },
      },
      users: users.map((u) => ({ ...u, isOnline: onlineSet.has(u.id) })),
    };
  }

  async deactivateCompany(id: string) {
    const company = await this.prisma.company.update({
      where: { id },
      data: { isActive: false, billingStatus: 'DEACTIVATED' },
    });
    // Live-notify every connected session of this company so the write
    // lockout (banner + blocked writes) applies immediately, without
    // waiting for a reload / the next /auth/me poll.
    this.gateway.server
      .to(`company-${id}`)
      .emit('companyStatusChanged', { companyId: id, isActive: false });
    return company;
  }

  async reactivateCompany(id: string) {
    const prev = await this.prisma.company.findUnique({
      where: { id },
      select: { billingStatus: true, pilotEndsAt: true },
    });
    const company = await this.prisma.company.update({
      where: { id },
      // Back from DEACTIVATED: neutral TRIAL until the admin sets the real one. A past end date
      // goes too, or TrialExpiryService would lock the company again within the hour.
      data: {
        isActive: true,
        ...(prev?.pilotEndsAt && prev.pilotEndsAt <= new Date() ? { pilotEndsAt: null } : {}),
        ...(prev?.billingStatus === 'DEACTIVATED' ? { billingStatus: 'TRIAL' } : {}),
      },
    });
    this.gateway.server
      .to(`company-${id}`)
      .emit('companyStatusChanged', { companyId: id, isActive: true });
    return company;
  }


  // ── Sign-in problems ───────────────────────────────────────────────────

  /**
   * Driver sign-in trouble from AuthAuditLog over the last `days`: wrong codes,
   * locked codes, failed deliveries and codes issued but never used within
   * `NOT_USED_MINUTES` ("the code didn't arrive").
   */
  async getLoginIssues(opts: { days?: number; companyId?: string }) {
    const days = Math.min(Math.max(opts.days ?? 7, 1), 60);
    const since = new Date(Date.now() - days * 86_400_000);
    const rows = await this.prisma.authAuditLog.findMany({
      where: {
        createdAt: { gte: since },
        action: { in: ['CODE_ISSUED', 'CODE_USED', 'CODE_FAILED', 'CODE_LOCKED', 'DELIVERY_FAILED'] },
        ...(opts.companyId ? { companyId: opts.companyId } : {}),
      },
      orderBy: { createdAt: 'desc' },
      take: 2000,
      select: {
        id: true,
        action: true,
        channel: true,
        ip: true,
        createdAt: true,
        companyId: true,
        driver: { select: { id: true, firstName: true, lastName: true, phone: true } },
      },
    });
    const companyIds = [...new Set(rows.map((r) => r.companyId).filter((x): x is string => !!x))];
    const companies = await this.prisma.company.findMany({
      where: { id: { in: companyIds } },
      select: { id: true, name: true },
    });
    const nameOf = new Map(companies.map((c) => [c.id, c.name]));

    // Used-times per driver, to spot issued codes nobody used.
    const used = new Map<string, number[]>();
    for (const r of rows) {
      if (r.action === 'CODE_USED' && r.driver) {
        const list = used.get(r.driver.id) ?? [];
        list.push(r.createdAt.getTime());
        used.set(r.driver.id, list);
      }
    }
    const graceMs = NOT_USED_MINUTES * 60_000;
    const now = Date.now();
    const events = rows
      .filter((r) => r.action !== 'CODE_USED')
      .map((r) => {
        const t = r.createdAt.getTime();
        const notUsed =
          r.action === 'CODE_ISSUED' &&
          !!r.driver &&
          now - t > graceMs &&
          !(used.get(r.driver.id) ?? []).some((u) => u >= t && u - t <= graceMs);
        return {
          id: r.id,
          action: r.action,
          channel: r.channel,
          ip: r.ip,
          createdAt: r.createdAt,
          driver: r.driver,
          company: r.companyId ? { id: r.companyId, name: nameOf.get(r.companyId) ?? '' } : null,
          notUsed,
        };
      })
      // A plain issued-and-used code is not an issue.
      .filter((e) => e.action !== 'CODE_ISSUED' || e.notUsed);
    return { days, notUsedMinutes: NOT_USED_MINUTES, events };
  }

  // ── Company trucks ─────────────────────────────────────────────────────

  /**
   * Every truck of the company (active and inactive) with how many trips it
   * had in `from`..`to` (YYYY-MM-DD, inclusive). A trip's date is its first
   * stop's date, else its creation day (UTC) — the same rule as billing.
   */
  async getCompanyTrucks(companyId: string, from: string, to: string) {
    const day = /^\d{4}-\d{2}-\d{2}$/;
    if (!day.test(from) || !day.test(to) || from > to) {
      throw new BadRequestException('errors.invalidPeriod');
    }
    const exists = await this.prisma.company.findUnique({
      where: { id: companyId },
      select: { id: true },
    });
    if (!exists) throw new NotFoundException('errors.companyNotFound');

    const [trucks, counts] = await Promise.all([
      this.prisma.truck.findMany({
        where: { companyId },
        orderBy: { plate: 'asc' },
        select: {
          id: true,
          plate: true,
          isActive: true,
          currentDriver: { select: { firstName: true, lastName: true } },
          manager: { select: { firstName: true, lastName: true } },
        },
      }),
      this.prisma.$queryRaw<{ truckId: string; trips: bigint }[]>`
        SELECT t."truckId", COUNT(*) AS trips
        FROM "Trip" t
        LEFT JOIN LATERAL (
          SELECT s."windowDate" FROM "TripStop" s
          WHERE s."tripId" = t.id
          ORDER BY s."order" ASC LIMIT 1
        ) fs ON true
        WHERE t."companyId" = ${companyId}
          AND t."deletedAt" IS NULL
          AND COALESCE(
                fs."windowDate",
                to_char(t."createdAt" AT TIME ZONE 'UTC', 'YYYY-MM-DD')
              ) BETWEEN ${from} AND ${to}
        GROUP BY t."truckId"`,
    ]);
    const tripsBy = new Map(counts.map((c) => [c.truckId, Number(c.trips)]));
    const rows = trucks.map((tr) => ({
      id: tr.id,
      plate: tr.plate,
      isActive: tr.isActive,
      driver: tr.currentDriver,
      manager: tr.manager,
      trips: tripsBy.get(tr.id) ?? 0,
    }));
    return {
      from,
      to,
      total: rows.length,
      active: rows.filter((r) => r.isActive).length,
      inactive: rows.filter((r) => !r.isActive).length,
      trucks: rows,
    };
  }

  // ── Pilot usage ────────────────────────────────────────────────────────

  /**
   * How a company really uses the product over the last `days`: share of trips
   * where the driver set statuses, uploaded documents, driver activity (seen in
   * 7 days / never signed in) and the company's last activity. The status
   * share counts only trips that logged a status event in the period
   * (TripStatusEvent exists from its deploy on).
   */
  async getCompanyUsage(companyId: string, days = 30) {
    const exists = await this.prisma.company.findUnique({
      where: { id: companyId },
      select: { id: true },
    });
    if (!exists) throw new NotFoundException('errors.companyNotFound');
    const d = Math.min(Math.max(days, 1), 365);
    const since = new Date(Date.now() - d * 86_400_000);
    const weekAgo = new Date(Date.now() - 7 * 86_400_000);

    const [
      trips,
      eventTrips,
      driverTrips,
      documents,
      drivers,
      lastSeen,
      lastTrip,
      lastDoc,
      lastEvent,
    ] = await Promise.all([
      this.prisma.trip.count({
        where: { companyId, deletedAt: null, createdAt: { gte: since } },
      }),
      this.prisma.tripStatusEvent.findMany({
        where: { companyId, createdAt: { gte: since } },
        distinct: ['tripId'],
        select: { tripId: true },
      }),
      this.prisma.tripStatusEvent.findMany({
        where: { companyId, createdAt: { gte: since }, actorRole: 'DRIVER' },
        distinct: ['tripId'],
        select: { tripId: true },
      }),
      this.prisma.tripDocument.count({
        where: {
          deletedAt: null,
          createdAt: { gte: since },
          trip: { companyId },
        },
      }),
      this.prisma.user.findMany({
        where: { companyId, role: 'DRIVER', isActive: true, deletedAt: null },
        select: { id: true, firstName: true, lastName: true, phone: true, lastSeenAt: true },
        orderBy: { firstName: 'asc' },
      }),
      this.prisma.user.aggregate({
        where: { companyId, isSystem: false },
        _max: { lastSeenAt: true },
      }),
      this.prisma.trip.aggregate({ where: { companyId }, _max: { createdAt: true } }),
      this.prisma.tripDocument.aggregate({
        where: { trip: { companyId } },
        _max: { createdAt: true },
      }),
      this.prisma.tripStatusEvent.aggregate({
        where: { companyId },
        _max: { createdAt: true },
      }),
    ]);

    const stamps = [
      lastSeen._max.lastSeenAt,
      lastTrip._max.createdAt,
      lastDoc._max.createdAt,
      lastEvent._max.createdAt,
    ].filter((x): x is Date => !!x);
    const lastActivityAt = stamps.length
      ? new Date(Math.max(...stamps.map((s) => s.getTime())))
      : null;

    const withEvents = eventTrips.length;
    const byDriver = driverTrips.length;
    return {
      days: d,
      trips,
      statusTrips: withEvents,
      driverStatusTrips: byDriver,
      /** 0..1, null while no trip logged a status change yet. */
      driverStatusShare: withEvents ? byDriver / withEvents : null,
      documents,
      drivers: {
        total: drivers.length,
        activeLast7d: drivers.filter((x) => x.lastSeenAt && x.lastSeenAt >= weekAgo).length,
        neverSignedIn: drivers
          .filter((x) => !x.lastSeenAt)
          .map(({ id, firstName, lastName, phone }) => ({ id, firstName, lastName, phone })),
      },
      lastActivityAt,
    };
  }

  // ── Billing ────────────────────────────────────────────────────────────

  /**
   * Per company, for `month` (YYYY-MM): the paid trucks, drivers, managers
   * and the amount. A truck is paid when it had at least one trip in the
   * month; a trip belongs to the month of its first stop's date
   * (`TripStop.windowDate`), or of `createdAt` when that stop has no date.
   * Deleted trips don't count. Months are UTC.
   */
  /**
   * AI report for one month (UTC), per company and in total: requests and
   * failures, trips created from an order with AI (Trip.importKey), tokens,
   * what it cost us (AiUsage.costUsd) and what the company owes for it
   * (AI trips × Company.aiPricePerTrip). All money in USD. Every company,
   * the admin's own included — this is a cost report, not a client list.
   */
  async getAiUsage(month: string) {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
      throw new BadRequestException('errors.invalidMonth');
    }
    const [y, m] = month.split('-').map(Number);
    const from = new Date(Date.UTC(y, m - 1, 1));
    const to = new Date(Date.UTC(y, m, 1));
    const inMonth = { gte: from, lt: to };

    const [companies, usage, failed, trips] = await Promise.all([
      this.prisma.company.findMany({
        orderBy: { name: 'asc' },
        select: { id: true, name: true, aiEnabled: true, aiPricePerTrip: true },
      }),
      this.prisma.aiUsage.groupBy({
        by: ['companyId'],
        where: { createdAt: inMonth },
        _count: { _all: true },
        _sum: { inputTokens: true, outputTokens: true, costUsd: true },
      }),
      this.prisma.aiUsage.groupBy({
        by: ['companyId'],
        where: { createdAt: inMonth, status: { not: 'OK' } },
        _count: { _all: true },
      }),
      this.prisma.trip.groupBy({
        by: ['companyId'],
        where: { createdAt: inMonth, importKey: { not: null }, deletedAt: null },
        _count: { _all: true },
      }),
    ]);

    const usageBy = new Map(usage.map((u) => [u.companyId, u]));
    const failedBy = new Map(failed.map((f) => [f.companyId, f._count._all]));
    const tripsBy = new Map(trips.map((t) => [t.companyId, t._count._all]));
    const usd = (n: number) => Math.round(n * 100) / 100;

    const rows = companies.map((c) => {
      const u = usageBy.get(c.id);
      const aiTrips = tripsBy.get(c.id) ?? 0;
      const price = c.aiPricePerTrip === null ? null : Number(c.aiPricePerTrip);
      const cost = Number(u?._sum.costUsd ?? 0);
      const revenue = price === null ? null : usd(price * aiTrips);
      return {
        companyId: c.id,
        name: c.name,
        aiEnabled: c.aiEnabled,
        aiPricePerTrip: price,
        requests: u?._count._all ?? 0,
        failed: failedBy.get(c.id) ?? 0,
        aiTrips,
        inputTokens: u?._sum.inputTokens ?? 0,
        outputTokens: u?._sum.outputTokens ?? 0,
        costUsd: usd(cost),
        revenueUsd: revenue,
        marginUsd: revenue === null ? null : usd(revenue - cost),
      };
    });

    const sum = (pick: (r: (typeof rows)[number]) => number | null) =>
      rows.reduce((acc, r) => acc + (pick(r) ?? 0), 0);
    return {
      month,
      currency: 'USD',
      totals: {
        requests: sum((r) => r.requests),
        failed: sum((r) => r.failed),
        aiTrips: sum((r) => r.aiTrips),
        inputTokens: sum((r) => r.inputTokens),
        outputTokens: sum((r) => r.outputTokens),
        costUsd: usd(sum((r) => r.costUsd)),
        revenueUsd: usd(sum((r) => r.revenueUsd)),
        marginUsd: usd(sum((r) => r.revenueUsd) - sum((r) => r.costUsd)),
      },
      companies: rows,
    };
  }

  async getBilling(month: string, adminId?: string) {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
      throw new BadRequestException('errors.invalidMonth');
    }
    const excludeCompanyId = adminId
      ? await this.getAdminCompanyId(adminId)
      : undefined;

    const [companies, truckRows, people, seenRows, tripRows] = await Promise.all([
      this.prisma.company.findMany({
        where: excludeCompanyId ? { NOT: { id: excludeCompanyId } } : undefined,
        orderBy: { name: 'asc' },
        select: {
          id: true,
          name: true,
          createdAt: true,
          isActive: true,
          billingStatus: true,
          pricePerTruck: true,
          currency: true,
          pilotEndsAt: true,
          adminNote: true,
          aiEnabled: true,
        },
      }),
      this.prisma.$queryRaw<{ companyId: string; trucks: bigint }[]>`
        WITH trip_month AS (
          SELECT t."companyId", t."truckId",
                 COALESCE(
                   substring(fs."windowDate" from 1 for 7),
                   to_char(t."createdAt" AT TIME ZONE 'UTC', 'YYYY-MM')
                 ) AS month
          FROM "Trip" t
          LEFT JOIN LATERAL (
            SELECT s."windowDate" FROM "TripStop" s
            WHERE s."tripId" = t.id
            ORDER BY s."order" ASC LIMIT 1
          ) fs ON true
          WHERE t."deletedAt" IS NULL
        )
        SELECT "companyId", COUNT(DISTINCT "truckId") AS trucks
        FROM trip_month WHERE month = ${month}
        GROUP BY "companyId"`,
      this.prisma.user.groupBy({
        by: ['companyId', 'role'],
        where: {
          deletedAt: null,
          isSystem: false,
          role: { in: ['DRIVER', 'MANAGER', 'TEAMLEAD'] },
        },
        _count: { _all: true },
      }),
      this.prisma.user.groupBy({
        by: ['companyId'],
        where: { isSystem: false },
        _max: { lastSeenAt: true },
      }),
      this.prisma.trip.groupBy({
        by: ['companyId'],
        _max: { createdAt: true },
      }),
    ]);

    // Last sign of life per company: newest sign-in / app use or new trip.
    const lastBy = new Map<string, Date>();
    const bump = (id: string | null, at: Date | null | undefined) => {
      if (!id || !at) return;
      const cur = lastBy.get(id);
      if (!cur || at > cur) lastBy.set(id, at);
    };
    for (const r of seenRows) bump(r.companyId, r._max.lastSeenAt);
    for (const r of tripRows) bump(r.companyId, r._max.createdAt);

    const trucksBy = new Map(truckRows.map((r) => [r.companyId, Number(r.trucks)]));
    const peopleBy = new Map<string, { drivers: number; managers: number }>();
    for (const p of people) {
      if (!p.companyId) continue;
      const e = peopleBy.get(p.companyId) ?? { drivers: 0, managers: 0 };
      if (p.role === 'DRIVER') e.drivers += p._count._all;
      else e.managers += p._count._all;
      peopleBy.set(p.companyId, e);
    }

    return {
      month,
      companies: companies.map((c) => {
        const paidTrucks = trucksBy.get(c.id) ?? 0;
        const price = c.pricePerTruck ? Number(c.pricePerTruck) : null;
        return {
          ...c,
          pricePerTruck: price,
          paidTrucks,
          lastActivityAt: lastBy.get(c.id) ?? null,
          drivers: peopleBy.get(c.id)?.drivers ?? 0,
          managers: peopleBy.get(c.id)?.managers ?? 0,
          amount: price === null ? null : Math.round(price * paidTrucks * 100) / 100,
        };
      }),
    };
  }

  async updateBilling(id: string, dto: UpdateBillingDto) {
    const exists = await this.prisma.company.findUnique({
      where: { id },
      select: { id: true },
    });
    if (!exists) throw new NotFoundException('errors.companyNotFound');
    const data: Prisma.CompanyUpdateInput = {
      billingStatus: dto.billingStatus,
      pricePerTruck: dto.pricePerTruck,
      currency: dto.currency?.toUpperCase(),
      pilotEndsAt:
        dto.pilotEndsAt === undefined
          ? undefined
          : dto.pilotEndsAt === null
            ? null
            : new Date(dto.pilotEndsAt),
      adminNote: dto.adminNote === undefined ? undefined : dto.adminNote?.trim() || null,
      aiEnabled: dto.aiEnabled,
      aiPricePerTrip: dto.aiPricePerTrip,
    };
    // "Deactivated" billing status and the access switch are one thing.
    if (dto.billingStatus === 'DEACTIVATED') data.isActive = false;
    const company = await this.prisma.company.update({ where: { id }, data });
    if (dto.billingStatus === 'DEACTIVATED') {
      this.gateway.server
        .to(`company-${id}`)
        .emit('companyStatusChanged', { companyId: id, isActive: false });
    }
    return company;
  }
  async resendInvite(id: string, email: string) {
    const exists = await this.prisma.company.findFirst({ where: { id } });
    if (!exists) throw new NotFoundException('errors.companyNotFound');

    // Company links are single-use and expire, so every resend issues a fresh
    // 7-day token (this is also how a company gets another team lead).
    const inviteExpiry = new Date();
    inviteExpiry.setDate(inviteExpiry.getDate() + 7);
    const company = await this.prisma.company.update({
      where: { id },
      data: { inviteToken: uuidv4(), inviteExpiry, inviteEmail: email },
    });

    // Must match the public register route (route group `(auth)` is NOT in the
    // URL → it's `/register`, not `/auth/register`). Kept in sync with
    // createCompany above.
    const inviteLink = `${process.env.FRONTEND_URL}/register?token=${company.inviteToken}`;
    await this.mail.sendCompanyInvite(email, company.name, inviteLink);

    return { message: 'Invite відправлено!' };
  }

  /**
   * Users with a live socket right now, across every company except the
   * admin's own — backs the dashboard's real-time "online now" list. "Online"
   * = an open socket (from the gateway), the truest signal.
   */
  async getOnlineUsers(adminId?: string) {
    const excludeCompanyId = adminId
      ? await this.getAdminCompanyId(adminId)
      : undefined;
    const onlineIds = await this.gateway.getOnlineUserIds();
    if (onlineIds.length === 0) return [];
    return this.prisma.user.findMany({
      where: {
        id: { in: onlineIds },
        isActive: true,
        role: { in: ['DRIVER', 'MANAGER', 'TEAMLEAD'] },
        ...(excludeCompanyId ? { NOT: { companyId: excludeCompanyId } } : {}),
      },
      orderBy: [{ role: 'asc' }, { firstName: 'asc' }],
      select: {
        id: true,
        firstName: true,
        lastName: true,
        role: true,
        avatar: true,
        status: true,
        company: { select: { id: true, name: true } },
      },
    });
  }
}
