import { HAS_PLAN } from './day-plan.service';
import { Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { fullName } from '../common/utils/full-name';
import { OPEN_TRIP_STATUSES, sortByProgress } from '../trips/trip-order';
import {
  boardColumn,
  isLate,
  wasLoaded,
  nextStop,
  wallClock,
  type BoardColumn,
} from './planner-board';

export type BoardScope = 'my' | 'team' | 'all';

/** The active trucks of a company a scope covers, or one manager's of them. */
function scopedTrucks(
  companyId: string,
  userId: string,
  scope: BoardScope,
  managerId?: string,
): Prisma.TruckWhereInput {
  return {
    companyId,
    isActive: true,
    ...(scope === 'my' && { managerId: userId }),
    ...(scope === 'team' && {
      OR: [{ managerId: userId }, { manager: { teamleadId: userId } }],
    }),
    // AND: narrows the scope, never replaces it.
    ...(managerId && { AND: { managerId } }),
  };
}

const DEFAULT_TZ = 'Europe/Warsaw';

const STOP_SELECT = {
  id: true,
  type: true,
  order: true,
  name: true,
  address: true,
  coords: true,
  windowDate: true,
  windowStart: true,
  windowEnd: true,
  windowEndDate: true,
} as const;

export interface BoardMessage {
  content: string;
  kind: 'text' | 'file' | 'voice';
  senderId: string;
  senderName: string;
  mine: boolean;
  createdAt: string;
}

type MsgRow = {
  key: string;
  content: string | null;
  kind: 'text' | 'file' | 'voice';
  senderId: string;
  createdAt: Date;
};

/** The calendar's "to the end of the queue" range is capped at this. */
const QUEUE_MAX_DAYS = 63;

/** "YYYY-MM-DD" + n days. */
function addDays(date: string, n: number): string {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

@Injectable()
export class PlannerService {
  constructor(private prisma: PrismaService) {}

  /**
   * A trip's status history for the planner panel's status strip: when it
   * was created, then every status change with who made it. Any trip of the
   * caller's company (like the board's "all" view).
   */
  async tripHistory(userId: string, tripId: string) {
    const me = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { companyId: true },
    });
    const trip = me?.companyId
      ? await this.prisma.trip.findFirst({
          where: { id: tripId, companyId: me.companyId },
          select: {
            createdAt: true,
            status: true,
            atUnloading: true,
            statusEvents: {
              orderBy: { createdAt: 'asc' },
              select: {
                fromStatus: true,
                toStatus: true,
                atUnloading: true,
                actorId: true,
                actorRole: true,
                createdAt: true,
              },
            },
          },
        })
      : null;
    if (!trip) throw new NotFoundException('errors.tripNotFound');
    const actorIds = [
      ...new Set(trip.statusEvents.map((e) => e.actorId).filter(Boolean)),
    ] as string[];
    const actors = actorIds.length
      ? await this.prisma.user.findMany({
          where: { id: { in: actorIds } },
          select: { id: true, firstName: true, lastName: true },
        })
      : [];
    const name = new Map(actors.map((u) => [u.id, fullName(u)]));
    return {
      createdAt: trip.createdAt.toISOString(),
      events: trip.statusEvents.map((e, i, all) => ({
        from: e.fromStatus,
        to: e.toStatus,
        /**
         * On site: at the unloading place? Events older than this mark don't
         * know (undefined: the history decides); the trip knows its own.
         */
        atUnloading:
          e.toStatus !== 'ON_SITE'
            ? undefined
            : i === all.length - 1 && trip.status === 'ON_SITE'
              ? trip.atUnloading
              : e.atUnloading || undefined,
        at: e.createdAt.toISOString(),
        actorName: e.actorId ? (name.get(e.actorId) ?? null) : null,
        actorRole: e.actorRole,
      })),
    };
  }

  /**
   * The calendar plan for `days` days from `from`: the trips of the board's
   * trucks (same scope rule) — every open one, plus finished ones with a stop
   * in the range — and which days already have a day plan. The client joins
   * them to the board's trucks by `truckId`.
   *
   * Per truck the open trip `sortByProgress` puts first is `current`; the
   * other open ones are queued.
   *
   * Without `days` the range runs to the Sunday of the week of the last
   * dated stop of the open trips (at least one week, at most QUEUE_MAX_DAYS).
   */
  async calendar(
    userId: string,
    scope: BoardScope,
    from: string,
    days?: number,
    managerId?: string,
  ) {
    const me = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { companyId: true },
    });
    if (!me?.companyId) {
      return { from, to: addDays(from, (days ?? 7) - 1), trips: [], plans: [] };
    }

    const truckWhere = scopedTrucks(me.companyId, userId, scope, managerId);
    const to = days
      ? addDays(from, days - 1)
      : await this.queueEnd(me.companyId, truckWhere, from);
    const inRange = { gte: from, lte: to };
    const [trips, plans, memos] = await Promise.all([
      this.prisma.trip.findMany({
        where: {
          companyId: me.companyId,
          deletedAt: null,
          truck: truckWhere,
          OR: [
            { status: { in: [...OPEN_TRIP_STATUSES] } },
            {
              stops: {
                some: {
                  OR: [{ windowDate: inRange }, { windowEndDate: inRange }],
                },
              },
            },
          ],
        },
        select: {
          id: true,
          truckId: true,
          title: true,
          status: true,
          atUnloading: true,
          orderNumber: true,
          createdAt: true,
          stops: {
            select: {
              id: true,
              type: true,
              order: true,
              name: true,
              address: true,
              windowDate: true,
              windowStart: true,
              windowEnd: true,
              windowEndDate: true,
            },
            orderBy: { order: 'asc' },
          },
          statusEvents: {
            where: { toStatus: { in: ['LOADED', 'ASSIGNED', 'ACCEPTED'] } },
            select: { toStatus: true },
            orderBy: { createdAt: 'desc' },
            take: 1,
          },
        },
      }),
      this.prisma.dayPlan.findMany({
        where: {
          companyId: me.companyId,
          truck: truckWhere,
          date: inRange,
          ...HAS_PLAN,
        },
        select: { truckId: true, date: true, sentAt: true },
      }),
      this.prisma.truckMemo.findMany({
        where: { userId, truck: truckWhere, date: inRange },
        select: { truckId: true, date: true, content: true },
      }),
    ]);

    const openByTruck = new Map<string, typeof trips>();
    for (const t of trips) {
      if (!(OPEN_TRIP_STATUSES as readonly string[]).includes(t.status))
        continue;
      openByTruck.set(t.truckId, [...(openByTruck.get(t.truckId) ?? []), t]);
    }
    const currentIds = new Set(
      [...openByTruck.values()].map((list) => sortByProgress(list)[0].id),
    );

    return {
      from,
      to,
      trips: trips.map((t) => ({
        id: t.id,
        truckId: t.truckId,
        title: t.title,
        status: t.status,
        orderNumber: t.orderNumber,
        stops: t.stops,
        loaded: wasLoaded(
          t.status,
          t.statusEvents?.[0]?.toStatus,
          t.atUnloading,
        ),
        current: currentIds.has(t.id),
      })),
      plans: plans.map((p) => ({
        truckId: p.truckId,
        date: p.date,
        sent: !!p.sentAt,
      })),
      /** The caller's private notes. */
      memos,
    };
  }

  /**
   * The Sunday after the last dated stop of the open trips (one week from
   * `from` at least, QUEUE_MAX_DAYS at most).
   */
  private async queueEnd(
    companyId: string,
    truckWhere: Prisma.TruckWhereInput,
    from: string,
  ): Promise<string> {
    const trip = {
      companyId,
      deletedAt: null,
      status: { in: [...OPEN_TRIP_STATUSES] },
      truck: truckWhere,
    };
    const [byStart, byEnd] = await Promise.all([
      this.prisma.tripStop.findFirst({
        where: { trip, windowDate: { not: null } },
        orderBy: { windowDate: 'desc' },
        select: { windowDate: true },
      }),
      this.prisma.tripStop.findFirst({
        where: { trip, windowEndDate: { not: null } },
        orderBy: { windowEndDate: 'desc' },
        select: { windowEndDate: true },
      }),
    ]);
    const last = [byStart?.windowDate, byEnd?.windowEndDate, addDays(from, 6)]
      .filter((d): d is string => !!d)
      .sort()
      .pop()!;
    const sunday = addDays(
      last,
      (7 - new Date(`${last}T12:00:00Z`).getUTCDay()) % 7,
    );
    const max = addDays(from, QUEUE_MAX_DAYS - 1);
    return sunday > max ? max : sunday;
  }

  /**
   * The dispatcher board: every active truck of the caller's company (or only
   * the ones they manage), each in the column of its current trip.
   *
   * Privacy follows the chat rules: a card's last message comes only from
   * chats the caller takes part in — the trip chat sessions they manage, and
   * their own direct messages with the driver of an idle truck. Another
   * manager's truck shows its status but never their conversation.
   */
  async board(userId: string, scope: BoardScope, managerId?: string) {
    // companyId from the DB: AdminInterceptor nulls it on the request for ADMIN.
    const me = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { companyId: true, timezone: true },
    });
    const now = wallClock(new Date(), me?.timezone || DEFAULT_TZ);
    if (!me?.companyId) return { now, trucks: [] };

    const trucks = await this.prisma.truck.findMany({
      where: scopedTrucks(me.companyId, userId, scope, managerId),
      orderBy: { plate: 'asc' },
      select: {
        id: true,
        plate: true,
        status: true,
        manager: { select: { id: true, firstName: true, lastName: true } },
        currentDriver: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            avatar: true,
            status: true,
            statusUntil: true,
            lastSeenAt: true,
          },
        },
        trips: {
          where: { deletedAt: null, status: { in: [...OPEN_TRIP_STATUSES] } },
          select: {
            id: true,
            title: true,
            status: true,
            atUnloading: true,
            orderNumber: true,
            managerId: true,
            createdAt: true,
            stops: { select: STOP_SELECT, orderBy: { order: 'asc' } },
            // The latest phase change: LOADED earlier = heading to unloading.
            statusEvents: {
              where: { toStatus: { in: ['LOADED', 'ASSIGNED', 'ACCEPTED'] } },
              select: { toStatus: true },
              orderBy: { createdAt: 'desc' },
              take: 1,
            },
          },
        },
      },
    });

    const rows = trucks.map((t) => {
      const [current, ...queued] = sortByProgress(t.trips);
      return { truck: t, current: current ?? null, queued: queued.length };
    });

    const freeTruckIds = rows.filter((r) => !r.current).map((r) => r.truck.id);
    const idleDriverIds = rows
      .filter((r) => !r.current && r.truck.currentDriver)
      .map((r) => r.truck.currentDriver!.id);
    const currentTripIds = rows
      .filter((r) => r.current)
      .map((r) => r.current.id);

    const [lastDelivery, tripMsgs, dmMsgs, plans, pins] = await Promise.all([
      this.lastDeliveryByTruck(freeTruckIds),
      this.lastTripMessages(userId, currentTripIds),
      this.lastDirectMessages(userId, idleDriverIds),
      this.planState(me.companyId, now.slice(0, 10)),
      this.prisma.boardPin.findMany({
        where: { userId },
        select: { truckId: true, column: true, position: true },
      }),
    ]);
    const pinOf = new Map(
      pins.map((p) => [p.truckId, { column: p.column, position: p.position }]),
    );
    const names = await this.senderNames([
      ...[...tripMsgs.values(), ...dmMsgs.values()].map((m) => m.senderId),
    ]);
    const toMessage = (m: MsgRow | undefined): BoardMessage | null =>
      m
        ? {
            content: m.content ?? '',
            kind: m.kind,
            senderId: m.senderId,
            senderName: names.get(m.senderId) ?? '',
            mine: m.senderId === userId,
            createdAt: new Date(m.createdAt).toISOString(),
          }
        : null;

    return {
      now,
      trucks: rows.map(({ truck, current, queued }) => {
        const loaded = current
          ? wasLoaded(
              current.status,
              current.statusEvents?.[0]?.toStatus,
              current.atUnloading,
            )
          : false;
        const column: BoardColumn = boardColumn(current?.status, loaded);
        const next = current
          ? nextStop(current.stops, current.status, loaded)
          : null;
        return {
          id: truck.id,
          plate: truck.plate,
          /** Marked as under repair (Truck.status, independent of trips). */
          repair: truck.status === 'REPAIR',
          column,
          manager: truck.manager,
          driver: truck.currentDriver,
          trip: current && {
            id: current.id,
            title: current.title,
            status: current.status,
            orderNumber: current.orderNumber,
            // Who writes in the trip chat (the day plan goes there when it's me).
            managerId: current.managerId,
            /** The load went on in this run (ON_WAY / ON_SITE = to unloading). */
            loaded,
            nextStop: next,
            late: isLate(next, current.status, now),
          },
          queued,
          /** Today's day plan already went to the driver. */
          planSent: plans.sentToday.has(truck.id),
          /** In the "Запланована" column: has its instructions, needs no attention. */
          scheduled: plans.scheduled.has(truck.id),
          /** Placed by hand by the caller (counts only in that column). */
          pin: pinOf.get(truck.id) ?? null,
          lastDelivery: current ? null : (lastDelivery.get(truck.id) ?? null),
          lastMessage: current
            ? toMessage(tripMsgs.get(current.id))
            : truck.currentDriver
              ? toMessage(dmMsgs.get(truck.currentDriver.id))
              : null,
        };
      }),
    };
  }

  /** The caller's private note about a truck for a day ('' = none). */
  async truckMemo(userId: string, truckId: string, date: string) {
    const memo = await this.prisma.truckMemo.findUnique({
      where: { userId_truckId_date: { userId, truckId, date } },
      select: { content: true },
    });
    return { content: memo?.content ?? '' };
  }

  /** Write the caller's note about a truck of their company; empty = remove. */
  async saveTruckMemo(
    userId: string,
    truckId: string,
    date: string,
    content: string,
  ) {
    const me = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { companyId: true },
    });
    const truck =
      me?.companyId &&
      (await this.prisma.truck.findFirst({
        where: { id: truckId, companyId: me.companyId },
        select: { id: true },
      }));
    if (!truck) throw new NotFoundException('errors.truckNotFound');
    if (!content.trim()) {
      await this.prisma.truckMemo.deleteMany({
        where: { userId, truckId, date },
      });
    } else {
      await this.prisma.truckMemo.upsert({
        where: { userId_truckId_date: { userId, truckId, date } },
        create: { userId, truckId, date, content },
        update: { content },
      });
    }
    return { ok: true };
  }

  /**
   * The caller's own order of a column: `truckIds` top first, or none to go
   * back to the automatic order. Trucks they placed in it earlier that the
   * list doesn't name (hidden in the "my" view) stay, below the named ones.
   */
  async setCardOrder(userId: string, column: string, truckIds: string[]) {
    const me = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { companyId: true },
    });
    if (!me?.companyId) throw new NotFoundException('errors.truckNotFound');
    if (truckIds.length === 0) {
      await this.prisma.boardPin.deleteMany({ where: { userId, column } });
      return { ok: true };
    }
    const [own, rest] = await Promise.all([
      this.prisma.truck.count({
        where: { id: { in: truckIds }, companyId: me.companyId },
      }),
      this.prisma.boardPin.findMany({
        where: { userId, column, truckId: { notIn: truckIds } },
        orderBy: { position: 'asc' },
        select: { truckId: true },
      }),
    ]);
    if (own !== truckIds.length) {
      throw new NotFoundException('errors.truckNotFound');
    }
    const order = [...truckIds, ...rest.map((r) => r.truckId)];
    await this.prisma.$transaction([
      this.prisma.boardPin.deleteMany({
        where: { userId, OR: [{ column }, { truckId: { in: truckIds } }] },
      }),
      this.prisma.boardPin.createMany({
        data: order.map((truckId, position) => ({
          userId,
          truckId,
          column,
          position,
        })),
        skipDuplicates: true,
      }),
    ]);
    return { ok: true };
  }

  /**
   * Day plans from `today` on: which trucks got today's plan, and which sit
   * in "Запланована" — a sent plan puts a truck there unless a dispatcher
   * dragged it out (scheduled = false); dragging in sets scheduled = true.
   */
  private async planState(companyId: string, today: string) {
    const rows = await this.prisma.dayPlan.findMany({
      where: { companyId, date: { gte: today } },
      select: { truckId: true, date: true, sentAt: true, scheduled: true },
    });
    const sentToday = new Set<string>();
    const scheduled = new Set<string>();
    for (const r of rows) {
      if (r.date === today && r.sentAt) sentToday.add(r.truckId);
      if (r.scheduled === true || (r.scheduled === null && r.sentAt)) {
        scheduled.add(r.truckId);
      }
    }
    return { sentToday, scheduled };
  }

  /**
   * Where and when each idle truck finished its last trip: the last
   * unloading stop of its newest delivered trip, and when it was delivered.
   */
  private async lastDeliveryByTruck(truckIds: string[]) {
    const map = new Map<string, { address: string | null; at: string }>();
    if (truckIds.length === 0) return map;
    const rows = await this.prisma.$queryRaw<
      { truckId: string; address: string | null; at: Date }[]
    >(Prisma.sql`
      SELECT DISTINCT ON (t."truckId")
        t."truckId",
        (SELECT s.address FROM "TripStop" s
          WHERE s."tripId" = t.id
          ORDER BY (s.type = 'UNLOADING') DESC, s."order" DESC
          LIMIT 1) AS address,
        COALESCE(
          (SELECT ev."createdAt" FROM "TripStatusEvent" ev
            WHERE ev."tripId" = t.id AND ev."toStatus" = 'DELIVERED'
            ORDER BY ev."createdAt" DESC LIMIT 1),
          t."updatedAt") AS at
      FROM "Trip" t
      WHERE t."truckId" IN (${Prisma.join(truckIds)})
        AND t.status = 'DELIVERED'
        AND t."deletedAt" IS NULL
      ORDER BY t."truckId", t."updatedAt" DESC
    `);
    for (const r of rows) {
      map.set(r.truckId, {
        address: r.address,
        at: new Date(r.at).toISOString(),
      });
    }
    return map;
  }

  /** Newest message or file of each trip, from chat sessions I manage. */
  private async lastTripMessages(userId: string, tripIds: string[]) {
    const map = new Map<string, MsgRow>();
    if (tripIds.length === 0) return map;
    const ids = Prisma.join(tripIds);
    const rows = await this.prisma.$queryRaw<MsgRow[]>(Prisma.sql`
      SELECT DISTINCT ON (x.key) x.*
      FROM (
        SELECT m."tripId" AS key, m.content, 'text' AS kind,
               m."senderId", m."createdAt"
        FROM "Message" m
        JOIN "TripChatSession" s ON s.id = m."sessionId"
        WHERE m."tripId" IN (${ids})
          AND s."managerId" = ${userId}
          AND m."isSystem" = false
          AND m."deletedAt" IS NULL
        UNION ALL
        SELECT td."tripId" AS key,
               COALESCE(NULLIF(td.caption, ''), td."fileName") AS content,
               CASE WHEN td."fileType" = 'AUDIO' THEN 'voice' ELSE 'file' END AS kind,
               td."uploadedBy" AS "senderId", td."createdAt"
        FROM "TripDocument" td
        JOIN "Trip" t ON t.id = td."tripId"
        WHERE td."tripId" IN (${ids})
          AND t."managerId" = ${userId}
          AND td."deletedAt" IS NULL
      ) x
      ORDER BY x.key, x."createdAt" DESC
    `);
    for (const r of rows) map.set(r.key, r);
    return map;
  }

  /** Newest direct message between me and each of these drivers. */
  private async lastDirectMessages(userId: string, peerIds: string[]) {
    const map = new Map<string, MsgRow>();
    if (peerIds.length === 0) return map;
    const ids = Prisma.join(peerIds);
    const rows = await this.prisma.$queryRaw<MsgRow[]>(Prisma.sql`
      SELECT DISTINCT ON (key)
        CASE WHEN dm."senderId" = ${userId} THEN dm."receiverId"
             ELSE dm."senderId" END AS key,
        dm.content, 'text' AS kind, dm."senderId", dm."createdAt"
      FROM "DirectMessage" dm
      WHERE dm."deletedAt" IS NULL
        AND ((dm."senderId" = ${userId} AND dm."receiverId" IN (${ids}))
          OR (dm."receiverId" = ${userId} AND dm."senderId" IN (${ids})))
      ORDER BY key, dm."createdAt" DESC
    `);
    for (const r of rows) map.set(r.key, r);
    return map;
  }

  private async senderNames(ids: string[]) {
    const unique = [...new Set(ids)];
    const map = new Map<string, string>();
    if (unique.length === 0) return map;
    const users = await this.prisma.user.findMany({
      where: { id: { in: unique } },
      select: { id: true, firstName: true, lastName: true },
    });
    for (const u of users) map.set(u.id, fullName(u));
    return map;
  }
}
