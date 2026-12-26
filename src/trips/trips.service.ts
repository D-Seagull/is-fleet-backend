import {
  Injectable,
  Logger,
  NotFoundException,
  ForbiddenException,
  BadRequestException,
  ConflictException,
} from '@nestjs/common';

import { Cron } from '@nestjs/schedule';
import { Prisma, Role, TripStatus } from '@prisma/client';
import { PrismaService } from 'src/prisma/prisma.service';
import { CreateTripDto } from './dto/create-trip.dto';
import { AssignTruckDto, UpdateTripDto } from './dto/update-trip.dto';
import { MessagesGateway } from '../messages/messages.gateway';
import { TripChatSessionsService } from '../messages/trip-chat-sessions.service';
import { PushService } from '../push/push.service';
import { ReactionsService } from '../reactions/reactions.service';
import { fullName } from '../common/utils/full-name';
import { t } from '../i18n/i18n';
import {
  OPEN_TRIP_STATUSES,
  resolveAtUnloading,
  sortByProgress,
  tripStatusKey,
} from './trip-order';
import { normaliseConditions } from './trip-conditions';
import { shiftStops } from './shift-stops';
import { wasLoaded } from '../planner/planner-board';
import { pushTitle } from '../push/push-titles';
import {
  assertTruckInCompany,
  assertUserInCompany,
  MANAGER_ROLES,
} from '../common/utils/access';

/** "Are we heading to loading?" — re-ask after this long, at most this often. */
const DEPART_RETRY_MS = 20 * 60 * 1000;
const DEPART_MAX_PROMPTS = 3;

const tripInclude = {
  driver: {
    select: {
      id: true,
      firstName: true,
      lastName: true,
      avatar: true,
      status: true,
      statusUntil: true,
      lastSeenAt: true,
      phone: true,
    },
  },
  // managerId is here so clients can tell who may delete the trip without a
  // second request — the rule is the truck's current manager, or a teamlead.
  truck: { select: { id: true, plate: true, managerId: true } },
  manager: {
    select: { id: true, firstName: true, lastName: true, avatar: true },
  },
  stops: { orderBy: { order: 'asc' as const } },
  // Deleted files are gone for everyone — keep them out of every trip
  // payload, so attachment counts / lists never show them.
  documents: { where: { deletedAt: null } },
};

const ACTIVE_STATUSES = OPEN_TRIP_STATUSES;

/** Who is reading a trip — drivers get a narrower view (audit P1-5). */
type TripViewer = { id: string; role: string };

/**
 * A driver sees only trips they drive or drove (an earlier chat session on
 * the trip), never every trip of the company — the same set the driver app
 * shows (Trips list, trip card).
 */
function driverTripScope(viewer?: TripViewer): Prisma.TripWhereInput {
  if (viewer?.role !== 'DRIVER') return {};
  return {
    OR: [
      { driverId: viewer.id },
      { chatSessions: { some: { driverId: viewer.id } } },
    ],
  };
}

/**
 * Another driver's phone never reaches a driver: on a trip they drove before,
 * `driver` is now someone else. Their own phone (and anyone else's view) is
 * left as is.
 */
function hideOtherDriversPhone<
  T extends { driver?: { id: string; phone?: string | null } | null },
>(trip: T, viewer?: TripViewer): T {
  if (
    viewer?.role !== 'DRIVER' ||
    !trip.driver ||
    trip.driver.id === viewer.id
  ) {
    return trip;
  }
  return { ...trip, driver: { ...trip.driver, phone: null } };
}

/**
 * A deleted trip stays readable (list, chat, files) but is no longer a live
 * load: clients grey it out and read `deletedBy` for the "deleted by" banner.
 */
type DeletedByUser = {
  id: string;
  firstName: string | null;
  lastName: string | null;
} | null;

/** Push body: trip title + first loading address (when there is one). */
function tripSummary(trip: {
  title: string;
  stops?: { type: string; address: string | null }[];
}): string {
  const address = trip.stops
    ?.find((s) => s.type === 'LOADING')
    ?.address?.trim();
  return address ? `${trip.title}\n${address}` : trip.title;
}

/** Leaving ACCEPTED (set off, delivered, …) ends any pending depart prompt;
 *  going back to ASSIGNED makes it askable again from scratch. */
function departResetFor(status?: TripStatus) {
  if (!status || status === 'ACCEPTED') return {};
  return status === 'ASSIGNED'
    ? { departPromptAt: null, departPromptCount: 0 }
    : { departPromptAt: null };
}

import { driverStillInCompany } from '../common/utils/access';
import { chatTag } from '../push/chat-tag';

@Injectable()
export class TripsService {
  private readonly logger = new Logger(TripsService.name);

  constructor(
    private prisma: PrismaService,
    private gateway: MessagesGateway,
    private sessions: TripChatSessionsService,
    private push: PushService,
    private reactions: ReactionsService,
  ) {}

  /**
   * Notify everyone who needs to re-fetch a trip after it changes: its chat
   * room, the company room (web managers' lists), and the driver's personal
   * room — the last is what makes the mobile Trips list / active-trip refresh
   * live without a reload.
   */
  private emitTripUpdated(
    tripId: string,
    companyId?: string | null,
    driverId?: string | null,
  ) {
    this.gateway.server.to(tripId).emit('tripUpdated', { tripId });
    if (companyId) {
      this.gateway.server
        .to(`company-${companyId}`)
        .emit('tripUpdated', { tripId });
    }
    if (driverId) {
      this.gateway.server.to(driverId).emit('tripUpdated', { tripId });
    }
  }

  async create(companyId: string, managerId: string, dto: CreateTripDto) {
    // Driver and truck from the body must be this company's — otherwise the
    // response (and a push) would hand over another company's driver.
    await assertUserInCompany(
      this.prisma,
      dto.driverId,
      companyId,
      ['DRIVER'],
      'errors.driverNotFound',
    );
    await assertTruckInCompany(this.prisma, dto.truckId, companyId);

    // Same import key again → the trip that key already made, no second
    // trip, chat session or push. Scoped to the company: a key is not a
    // way to read another company's trip.
    if (dto.importKey) {
      const existing = await this.findByImportKey(dto.importKey, companyId);
      if (existing) return existing;
    }

    let trip: Prisma.TripGetPayload<{ include: typeof tripInclude }>;
    try {
      trip = await this.prisma.trip.create({
        data: {
          title: dto.title,
          importKey: dto.importKey,
          managerId,
          driverId: dto.driverId,
          truckId: dto.truckId,
          companyId,
          notes: dto.notes,
          conditions: normaliseConditions(dto.conditions),
          orderNumber: dto.orderNumber,
          stops: dto.stops?.length
            ? {
                create: dto.stops.map((s, i) => ({
                  type: s.type,
                  order: s.order ?? i,
                  name: s.name,
                  address: s.address,
                  ref: s.ref,
                  coords: s.coords,
                  windowDate: s.windowDate,
                  windowStart: s.windowStart,
                  windowEnd: s.windowEnd,
                  windowEndDate: s.windowEndDate,
                })),
              }
            : undefined,
        },
        include: tripInclude,
      });
    } catch (err) {
      // Two requests with the same key raced past the lookup: the loser
      // hits the unique index and answers with the winner's trip.
      if (
        dto.importKey &&
        err instanceof Prisma.PrismaClientKnownRequestError &&
        err.code === 'P2002'
      ) {
        const existing = await this.findByImportKey(dto.importKey, companyId);
        if (existing) return existing;
      }
      throw err;
    }
    await this.sessions.openInitial(trip.id, trip.driverId, trip.managerId);

    // Push: notify the assigned driver right away — even mid-trip: they
    // accept it now (OK → ACCEPTED) and get "heading to loading?" once the
    // current load is delivered. Body: trip title + first loading address.
    // `NEW_TRIP` category = OK action on the system banner.
    await this.push.sendLocalizedToUsers(
      [trip.driverId],
      (lang) => ({
        title: t(lang, 'push.newLoading'),
        body: tripSummary(trip),
      }),
      {
        categoryId: 'NEW_TRIP',
        data: {
          type: 'NEW_TRIP',
          tripId: trip.id,
          truckId: trip.truckId,
          title: trip.title,
        },
      },
    );

    // Live-refresh the assigned driver's Trips list / active trip.
    this.emitTripUpdated(trip.id, companyId, trip.driverId);

    return trip;
  }

  private findByImportKey(importKey: string, companyId: string) {
    return this.prisma.trip.findFirst({
      where: { importKey, companyId },
      include: tripInclude,
    });
  }

  // Deleted trips are listed too (read-only, flagged by `deletedAt`).
  async findAll(companyId: string) {
    const trips = await this.prisma.trip.findMany({
      where: { companyId },
      include: tripInclude,
      orderBy: { createdAt: 'desc' },
    });
    return this.withDeletedBy(trips);
  }

  /** Adds `deletedBy` (who deleted it) to the deleted trips of a payload. */
  private async withDeletedBy<
    T extends { deletedAt: Date | null; deletedById: string | null },
  >(trips: T[]): Promise<(T & { deletedBy: DeletedByUser })[]> {
    const ids = [
      ...new Set(
        trips
          .filter((tr) => tr.deletedAt && tr.deletedById)
          .map((tr) => tr.deletedById as string),
      ),
    ];
    const users = ids.length
      ? await this.prisma.user.findMany({
          where: { id: { in: ids } },
          select: { id: true, firstName: true, lastName: true },
        })
      : [];
    const byId = new Map(users.map((u) => [u.id, u]));
    return trips.map((tr) => ({
      ...tr,
      deletedBy:
        tr.deletedAt && tr.deletedById
          ? (byId.get(tr.deletedById) ?? null)
          : null,
    }));
  }

  // trips for a specific truck (Chat + Trips tabs)
  async findByTruck(truckId: string, companyId: string, viewer?: TripViewer) {
    const trips = await this.prisma.trip.findMany({
      where: {
        truckId,
        companyId,
        ...driverTripScope(viewer),
      },
      include: tripInclude,
      orderBy: { createdAt: 'desc' },
    });
    const withBy = await this.withDeletedBy(trips);
    return withBy.map((t) => hideOtherDriversPhone(t, viewer));
  }

  // `viewer` narrows the result for a DRIVER (own trips only, no other
  // drivers' phones); internal callers pass none and get the full row.
  //
  // Strict by default: every mutation resolves the trip through here, and a
  // deleted trip must not be editable. Only the read endpoint passes
  // `includeDeleted` (a deleted trip opens read-only, flagged by `deletedAt`).
  async findOne(
    id: string,
    companyId: string,
    viewer?: TripViewer,
    opts: { includeDeleted?: boolean } = {},
  ) {
    const trip = await this.prisma.trip.findFirst({
      where: {
        id,
        companyId,
        ...(opts.includeDeleted ? {} : { deletedAt: null }),
        ...driverTripScope(viewer),
      },
      include: tripInclude,
    });
    if (!trip) throw new NotFoundException('errors.tripNotFound');
    const [withBy] = await this.withDeletedBy([trip]);
    return hideOtherDriversPhone(withBy, viewer);
  }

  // Driver's own trips — used by the driver mobile app. Deleted trips stay in
  // the list (read-only, flagged by `deletedAt`); they are never "active".
  async findMyTrips(driverId: string) {
    const trips = await this.prisma.trip.findMany({
      where: { driverId, ...driverStillInCompany(driverId) },
      include: tripInclude,
      orderBy: { createdAt: 'desc' },
    });
    return this.withDeletedBy(trips);
  }

  // Currently active trip for the driver (any non-DELIVERED status).
  // Перевіряємо також що трак ЗАРАЗ належить цьому водію —
  // щоб не повернути старий тріп після переводу водія на інший трак.
  async findMyActiveTrip(driverId: string) {
    const candidates = await this.prisma.trip.findMany({
      where: {
        driverId,
        deletedAt: null,
        ...driverStillInCompany(driverId),
        status: { in: [...ACTIVE_STATUSES] },
        truck: { currentDriverId: driverId },
      },
      include: tripInclude,
    });
    // In progress beats merely assigned; same status → the older load first,
    // so a queued order never jumps ahead of the one on the road.
    return sortByProgress(candidates)[0] ?? null;
  }

  // load message history for a trip.
  // Privacy: requester sees only sessions they participated in (or all if
  // they're a manager). Drivers retained across a manager swap see both
  // their old and new chats as one continuous stream.
  //
  // Pagination: fetches the latest `take` messages older than `before`
  // (or the latest overall if no cursor). Result is returned in ASC order
  // so clients can append it to existing history without reversing.
  async getMessages(
    tripId: string,
    companyId: string,
    requester: { id: string; role: string },
    opts: { take?: number; before?: Date } = {},
  ) {
    // A deleted trip's chat stays readable (history only).
    const trip = await this.prisma.trip.findFirst({
      where: { id: tripId, companyId },
    });
    if (!trip) throw new NotFoundException('errors.tripNotFound');

    const sessionIds = await this.sessions.getVisibleSessionIds(
      tripId,
      requester,
      { includeDeleted: true },
    );
    if (sessionIds.length === 0) return [];

    const take = opts.take ?? 50;
    const beforeClause = opts.before
      ? Prisma.sql`AND "createdAt" < ${opts.before}`
      : Prisma.empty;

    // Run the messages query and the reactions subquery in parallel so total
    // wall time is max(t1, t2) instead of t1 + t2. The reactions subquery
    // narrows to the same page-window as the main query via an IN clause,
    // so it returns exactly the rows we need to attach.
    const [rows, reactionRows] = await Promise.all([
      this.prisma.message.findMany({
        where: {
          sessionId: { in: sessionIds },
          ...(opts.before ? { createdAt: { lt: opts.before } } : {}),
        },
        include: {
          sender: {
            select: {
              id: true,
              firstName: true,
              lastName: true,
              avatar: true,
              status: true,
              statusUntil: true,
              lastSeenAt: true,
              role: true,
            },
          },
          replyTo: {
            select: {
              id: true,
              content: true,
              deletedAt: true,
              sender: {
                select: {
                  id: true,
                  firstName: true,
                  lastName: true,
                  avatar: true,
                },
              },
            },
          },
          replyToDocument: {
            select: {
              id: true,
              fileName: true,
              fileType: true,
              batchId: true,
              deletedAt: true,
              uploader: {
                select: {
                  id: true,
                  firstName: true,
                  lastName: true,
                  avatar: true,
                },
              },
            },
          },
        },
        orderBy: { createdAt: 'desc' },
        take,
      }),
      this.prisma.$queryRaw<
        Array<{ id: string; targetId: string; userId: string; emoji: string }>
      >(Prisma.sql`
        SELECT id, "targetId", "userId", emoji
        FROM "MessageReaction"
        WHERE "targetType" = 'TRIP'
          AND "targetId" IN (
            SELECT id FROM "Message"
            WHERE "sessionId" IN (${Prisma.join(sessionIds)})
              ${beforeClause}
            ORDER BY "createdAt" DESC
            LIMIT ${take}
          )
      `),
    ]);

    const reactionsByMsg = new Map<
      string,
      Array<{ id: string; userId: string; emoji: string }>
    >();
    for (const r of reactionRows) {
      let arr = reactionsByMsg.get(r.targetId);
      if (!arr) {
        arr = [];
        reactionsByMsg.set(r.targetId, arr);
      }
      arr.push({ id: r.id, userId: r.userId, emoji: r.emoji });
    }

    // Latest N fetched DESC; flip to ASC so the chat renders oldest-first.
    const messages = rows.reverse();
    return messages.map((m) => ({
      ...m,
      reactions: reactionsByMsg.get(m.id) ?? [],
    }));
  }

  /**
   * Log who changed a trip's status (pilot metric: how much the drivers do
   * themselves). Best effort — a failed log must never fail the status change.
   */
  private async recordStatusEvent(
    trip: {
      id: string;
      companyId: string;
      status: TripStatus;
      atUnloading?: boolean;
    },
    to: TripStatus | undefined,
    actor: { id: string; role: string } | null,
    atUnloading = false,
  ) {
    if (!to) return;
    // Loading place → unloading place is a change too, both are ON_SITE.
    const moved = to === 'ON_SITE' && atUnloading !== !!trip.atUnloading;
    if (to === trip.status && !moved) return;
    try {
      await this.prisma.tripStatusEvent.create({
        data: {
          tripId: trip.id,
          companyId: trip.companyId,
          fromStatus: trip.status,
          toStatus: to,
          atUnloading,
          actorId: actor?.id ?? null,
          actorRole: (actor?.role as Role | undefined) ?? null,
        },
      });
    } catch (err) {
      this.logger.error(
        `TripStatusEvent for ${trip.id} failed: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }

  /** What a status change writes: the status and, on site, which place. */
  private async statusData(
    trip: { id: string; status: TripStatus; atUnloading?: boolean },
    dto: UpdateTripDto,
  ) {
    if (!dto.status) return { atUnloading: undefined };
    if (dto.status !== 'ON_SITE') {
      return { status: dto.status, atUnloading: false };
    }
    // Only an older app leaves the place out; the history then decides.
    const milestone =
      dto.atUnloading === undefined && trip.status !== 'ON_SITE'
        ? await this.prisma.tripStatusEvent.findFirst({
            where: {
              tripId: trip.id,
              toStatus: { in: ['LOADED', 'ASSIGNED', 'ACCEPTED'] },
            },
            orderBy: { createdAt: 'desc' },
            select: { toStatus: true },
          })
        : null;
    return {
      status: dto.status,
      atUnloading: resolveAtUnloading(
        trip,
        dto.atUnloading,
        milestone?.toStatus,
      ),
    };
  }

  async updateStatus(
    id: string,
    companyId: string,
    dto: UpdateTripDto,
    actor: { id: string; role: string } | null = null,
  ) {
    const before = await this.findOne(id, companyId);
    const data = await this.statusData(before, dto);
    const updated = await this.prisma.trip.update({
      where: { id },
      data: { ...data, ...departResetFor(dto.status) },
    });
    await this.recordStatusEvent(before, dto.status, actor, data.atUnloading);
    this.emitTripUpdated(id, companyId, updated.driverId);
    if (dto.status) await this.afterStatusChange(updated.driverId, dto.status);
    return updated;
  }

  // update trip info (notes + stops) — replaces all stops
  async updateInfo(id: string, companyId: string, dto: UpdateTripDto) {
    const existing = await this.findOne(id, companyId);

    if (dto.stops !== undefined) {
      // delete all existing stops then recreate
      await this.prisma.tripStop.deleteMany({ where: { tripId: id } });
      if (dto.stops.length > 0) {
        await this.prisma.tripStop.createMany({
          data: dto.stops.map((s, i) => ({
            tripId: id,
            type: s.type,
            order: s.order ?? i,
            name: s.name,
            address: s.address,
            ref: s.ref,
            coords: s.coords,
            windowDate: s.windowDate,
            windowStart: s.windowStart,
            windowEnd: s.windowEnd,
            windowEndDate: s.windowEndDate,
          })),
        });
      }
    }

    const updated = await this.prisma.trip.update({
      where: { id },
      data: {
        notes: dto.notes,
        ...(dto.conditions !== undefined
          ? { conditions: normaliseConditions(dto.conditions) }
          : {}),
        orderNumber: dto.orderNumber,
        // назва рейсу перераховується клієнтом з адрес; оновлюємо лише коли передана
        ...(dto.title !== undefined ? { title: dto.title } : {}),
      },
      include: tripInclude,
    });
    this.emitTripUpdated(id, companyId, existing.driverId);
    return updated;
  }

  /**
   * Move the trip's dates by whole days (dragged along the planner calendar).
   * A manager moves only their own trips or those of trucks they manage.
   * Returns the moved stops: the client tells the driver about them in chat.
   */
  async shiftDates(
    id: string,
    companyId: string | null,
    days: number,
    actor: { id: string; role: string },
  ) {
    // Only ADMIN comes without a company (AdminInterceptor).
    if (!companyId && actor.role !== 'ADMIN') {
      throw new NotFoundException('errors.tripNotFound');
    }
    const trip = await this.prisma.trip.findFirst({
      where: { id, deletedAt: null, ...(companyId ? { companyId } : {}) },
      select: {
        title: true,
        orderNumber: true,
        status: true,
        companyId: true,
        driverId: true,
        managerId: true,
        truck: { select: { managerId: true } },
        stops: { orderBy: { order: 'asc' } },
        statusEvents: {
          where: { toStatus: { in: ['LOADED', 'ASSIGNED', 'ACCEPTED'] } },
          select: { toStatus: true },
          orderBy: { createdAt: 'desc' },
          take: 1,
        },
      },
    });
    if (!trip) throw new NotFoundException('errors.tripNotFound');
    if (
      actor.role === 'MANAGER' &&
      trip.managerId !== actor.id &&
      trip.truck.managerId !== actor.id
    ) {
      throw new ForbiddenException('errors.forbidden');
    }
    const moved =
      trip.status === 'DELIVERED'
        ? null
        : shiftStops(
            trip.stops,
            wasLoaded(trip.status, trip.statusEvents[0]?.toStatus),
            days,
          );
    if (!moved) throw new BadRequestException('errors.tripDatesNotMovable');

    await this.prisma.$transaction([
      ...moved.map((s) =>
        this.prisma.tripStop.update({
          where: { id: s.id },
          data: { windowDate: s.windowDate, windowEndDate: s.windowEndDate },
        }),
      ),
      this.prisma.trip.update({
        where: { id },
        data: { updatedAt: new Date() },
      }),
    ]);
    this.emitTripUpdated(id, trip.companyId, trip.driverId);
    return {
      id,
      title: trip.title,
      orderNumber: trip.orderNumber,
      driverId: trip.driverId,
      managerId: trip.managerId,
      stops: moved,
    };
  }

  /** Reassign a trip to a different driver (manager action).
   *  Якщо водій змінюється — закриваємо поточну чат-сесію і відкриваємо нову,
   *  щоб новий водій бачив чистий чат. Стара переписка зберігається в архіві. */
  async assignDriver(
    id: string,
    companyId: string,
    driverId: string,
    triggeredById: string,
  ) {
    const trip = await this.prisma.trip.findFirst({
      where: { id, companyId, deletedAt: null },
    });
    if (!trip) throw new NotFoundException('errors.tripNotFound');
    await assertUserInCompany(
      this.prisma,
      driverId,
      trip.companyId,
      ['DRIVER'],
      'errors.driverNotFound',
    );

    const driverChanged = trip.driverId !== driverId;

    const updated = await this.prisma.trip.update({
      where: { id },
      data: { driverId },
      include: tripInclude,
    });

    if (driverChanged) {
      const { systemMessage } = await this.sessions.closeAndOpenNew(
        id,
        'DRIVER_CHANGED',
        driverId,
        trip.managerId,
        triggeredById,
      );
      // The replaced driver's live sockets would keep receiving the new chat.
      this.gateway.server.in(trip.driverId).socketsLeave(id);
      this.emitTripUpdated(id, trip.companyId, driverId);
      if (systemMessage) {
        this.gateway.server.to(id).emit('newMessage', systemMessage);
        // Refresh the bell/badges of the trip's participants — the driver-change
        // system message is a fresh unread (skip whoever triggered it).
        const signal = { tripId: id, truckId: updated.truckId };
        if (driverId !== triggeredById) {
          this.gateway.server.to(driverId).emit('tripUnreadChanged', signal);
        }
        if (trip.managerId && trip.managerId !== triggeredById) {
          this.gateway.server
            .to(trip.managerId)
            .emit('tripUnreadChanged', signal);
        }
        if (trip.companyId) {
          this.gateway.server
            .to(`company-admin-${trip.companyId}`)
            .emit('tripUnreadChanged', signal);
        }
      }
    }

    return updated;
  }

  /**
   * Перецеп: рейс переїжджає на іншу машину разом з її поточним водієм.
   *
   * Менеджер лишається той самий — він тримає всю переписку по рейсу. Старий
   * водій втрачає рейс повністю: його чат-сесію закрито, а список рейсів у
   * застосунку фільтрується по поточному `Trip.driverId`.
   *
   * Доступна будь-якому менеджеру компанії, не лише тому, хто веде цей рейс:
   * перецеп трапляється в дорозі, і чекати «свого» менеджера нема коли.
   */
  async assignTruck(
    id: string,
    companyId: string | null,
    dto: AssignTruckDto,
    actor: { id: string; role: string },
  ) {
    // companyId приходить null для ADMIN (AdminInterceptor), тому далі всюди
    // користуємось компанією самого рейсу.
    const trip = await this.prisma.trip.findFirst({
      where: {
        id,
        deletedAt: null,
        ...(companyId ? { companyId } : {}),
      },
      include: {
        truck: { select: { id: true, plate: true, currentDriverId: true } },
      },
    });
    if (!trip) throw new NotFoundException('errors.tripNotFound');

    if (trip.truckId === dto.truckId) {
      return this.findOne(id, trip.companyId);
    }

    const target = await this.prisma.truck.findFirst({
      where: { id: dto.truckId, companyId: trip.companyId },
      select: { id: true, plate: true, currentDriverId: true, managerId: true },
    });
    if (!target) throw new NotFoundException('errors.truckNotFound');
    if (!target.currentDriverId) {
      throw new BadRequestException('errors.truckHasNoDriver');
    }

    // Зустрічний активний рейс цільової машини. Без стратегії відмовляємо і
    // віддаємо його опис — клієнт має показати вибір, а не мовчки перезаписати.
    const blocking = await this.prisma.trip.findFirst({
      where: {
        truckId: target.id,
        companyId: trip.companyId,
        deletedAt: null,
        id: { not: trip.id },
        status: { in: [...ACTIVE_STATUSES] },
      },
      include: {
        driver: { select: { id: true, firstName: true, lastName: true } },
      },
      orderBy: { createdAt: 'desc' },
    });

    if (blocking && !dto.onConflict) {
      throw new ConflictException({
        code: 'TARGET_TRUCK_BUSY',
        message: 'errors.targetTruckBusy',
        trip: {
          id: blocking.id,
          title: blocking.title,
          orderNumber: blocking.orderNumber,
          status: blocking.status,
          atUnloading: blocking.atUnloading,
          driverName: fullName(blocking.driver),
        },
      });
    }

    // Водія вихідної машини читаємо ДО переносу: при обміні він стане водієм
    // зустрічного рейсу.
    const sourceTruckId = trip.truckId;
    const sourceDriverId = trip.truck.currentDriverId;
    if (blocking && dto.onConflict === 'SWAP' && !sourceDriverId) {
      throw new BadRequestException('errors.truckHasNoDriver');
    }

    // REASSIGN: зустрічний рейс їде на третю машину. Усі перевірки — ДО будь-якої
    // зміни, щоб відмова не лишала половину перенесень.
    let thirdTruck: {
      id: string;
      plate: string;
      currentDriverId: string;
    } | null = null;
    if (blocking && dto.onConflict === 'REASSIGN') {
      thirdTruck = await this.resolveReassignTruck(
        dto.reassignToTruckId,
        trip.companyId,
        [target.id, sourceTruckId],
      );
    }

    if (blocking && thirdTruck) {
      // Обидва рейси міняються одним атомарним записом: або обидва, або жоден.
      const [movedTrip, movedBlocking] = await this.prisma.$transaction([
        this.prisma.trip.update({
          where: { id: trip.id },
          data: {
            truckId: target.id,
            driverId: target.currentDriverId,
          },
          include: tripInclude,
        }),
        this.prisma.trip.update({
          where: { id: blocking.id },
          data: {
            truckId: thirdTruck.id,
            driverId: thirdTruck.currentDriverId,
          },
          include: tripInclude,
        }),
      ]);
      await this.afterTripMoved(
        movedTrip,
        target.currentDriverId,
        trip.driverId,
        actor.id,
        trip.companyId,
      );
      await this.afterTripMoved(
        movedBlocking,
        thirdTruck.currentDriverId,
        blocking.driverId,
        actor.id,
        trip.companyId,
      );
    } else {
      await this.moveTripToTruck(
        trip.id,
        target.id,
        target.currentDriverId,
        trip.driverId,
        actor.id,
        trip.companyId,
      );
    }

    if (blocking && dto.onConflict === 'SWAP') {
      await this.moveTripToTruck(
        blocking.id,
        sourceTruckId,
        sourceDriverId as string,
        blocking.driverId,
        actor.id,
        trip.companyId,
      );
    } else if (blocking && dto.onConflict === 'COMPLETE_OTHER') {
      const done = await this.prisma.trip.update({
        where: { id: blocking.id },
        data: { status: 'DELIVERED' },
      });
      await this.recordStatusEvent(blocking, 'DELIVERED', actor);
      await this.sessions.closeActive(blocking.id, 'TRIP_COMPLETED');
      this.emitTripUpdated(blocking.id, trip.companyId, done.driverId);
    }

    // Другий менеджер нічого не натискав, а вантажівка під його рейсом щойно
    // змінилась. Рейс лишається його — міняється тільки машина, тож шлемо йому
    // рейс і нову машину, щоб клієнт показав вікно з переходом.
    const notifyTruckSwapped = (
      managerId: string,
      payload: {
        tripId: string;
        truckId: string;
        plate: string;
        title: string;
      },
    ) => {
      // Той, хто робив заміну, бачить результат у власному діалозі.
      if (managerId === actor.id) return;
      this.gateway.server.to(managerId).emit('tripTruckChanged', payload);
    };
    notifyTruckSwapped(trip.managerId, {
      tripId: trip.id,
      truckId: target.id,
      plate: target.plate,
      title: trip.title,
    });
    if (blocking && dto.onConflict === 'SWAP') {
      notifyTruckSwapped(blocking.managerId, {
        tripId: blocking.id,
        truckId: sourceTruckId,
        plate: trip.truck.plate,
        title: blocking.title,
      });
    }
    if (blocking && thirdTruck) {
      notifyTruckSwapped(blocking.managerId, {
        tripId: blocking.id,
        truckId: thirdTruck.id,
        plate: thirdTruck.plate,
        title: blocking.title,
      });
      // Власність третьої машини не чіпаємо, але її список у менеджерів
      // компанії змінився (на ній зʼявився рейс).
      this.gateway.server.to(`company-${trip.companyId}`).emit('truckChanged', {
        truckId: thirdTruck.id,
        previousTruckId: target.id,
        newDriverId: null,
        previousDriverId: null,
      });
    }

    // Машина йде за РЕЙСОМ, який на ній опинився: цільову забирає менеджер
    // цього рейсу, звільнену — менеджер зустрічного, якщо той туди переїхав.
    await this.syncTruckOwnership({
      companyId: trip.companyId,
      targetTruck: target,
      targetManagerId: trip.managerId,
      sourceTruckId,
      // при обміні на звільнену машину стає зустрічний рейс, тож і господар у
      // неї його; без обміну машина просто вільна — віддаємо її тому, хто
      // щойно втратив цільову, щоб ніхто не лишився без машини
      sourceManagerId:
        blocking && dto.onConflict === 'SWAP'
          ? blocking.managerId
          : target.managerId,
      triggeredById: actor.id,
    });

    return this.findOne(id, trip.companyId);
  }

  /**
   * Обмін машинами між менеджерами: кожна вантажівка дістається менеджеру
   * того рейсу, який на ній тепер стоїть. Менеджер А з машиною А і менеджер Б
   * з машиною Б після обміну мають машини Б і А відповідно — кожен лишається
   * при своєму рейсі й з машиною під ним.
   *
   * Раніше звільнена машина йшла попередньому власнику цільової, і це збігалось
   * із правильним результатом лише поки зустрічний рейс вів саме він. Варто було
   * рейсу на цільовій машині належати комусь третьому — і обмін розʼїжджався:
   * менеджер бачив свій рейс на чужій машині й не міг писати в чат.
   */
  private async syncTruckOwnership({
    companyId,
    targetTruck,
    targetManagerId,
    sourceTruckId,
    sourceManagerId,
    triggeredById,
  }: {
    companyId: string;
    targetTruck: { id: string; plate: string; managerId: string | null };
    targetManagerId: string;
    sourceTruckId: string;
    sourceManagerId: string | null;
    triggeredById: string;
  }) {
    const targetChanged = targetTruck.managerId !== targetManagerId;
    // Джерело чіпаємо, лише коли є кому його віддати.
    if (!targetChanged && !sourceManagerId) return;

    await this.prisma.$transaction([
      ...(targetChanged
        ? [
            this.prisma.truck.update({
              where: { id: targetTruck.id },
              data: { managerId: targetManagerId },
            }),
          ]
        : []),
      ...(sourceManagerId
        ? [
            this.prisma.truck.update({
              where: { id: sourceTruckId },
              data: { managerId: sourceManagerId },
            }),
          ]
        : []),
    ]);

    if (targetChanged) {
      await this.announceTruckManager(
        targetTruck.id,
        targetManagerId,
        triggeredById,
        companyId,
      );
    }
    if (sourceManagerId) {
      await this.announceTruckManager(
        sourceTruckId,
        sourceManagerId,
        triggeredById,
        companyId,
      );
    }

    // Списки машин у всіх менеджерів компанії застаріли. Крім кімнати компанії
    // б'ємо ще й персонально по обох менеджерах: саме в них міняється доступ
    // до чату рейсу, і чекати на перезавантаження сторінки вони не мають.
    const payload = {
      truckId: targetTruck.id,
      previousTruckId: sourceTruckId,
      newDriverId: null,
      previousDriverId: null,
    };
    this.gateway.server
      .to(`company-${companyId}`)
      .emit('truckChanged', payload);
    for (const managerId of new Set(
      [targetManagerId, sourceManagerId, targetTruck.managerId].filter(
        (x): x is string => !!x,
      ),
    )) {
      this.gateway.server.to(managerId).emit('truckChanged', payload);
    }
  }

  /**
   * Каже водієві машини, за ким вона тепер закріплена: системний рядок у
   * поточний чат його активного рейсу (сесію не рвемо) плюс пуш — той самий,
   * що й при зміні менеджера рейсу.
   */
  private async announceTruckManager(
    truckId: string,
    managerId: string,
    triggeredById: string,
    companyId: string,
  ) {
    const [truck, manager] = await Promise.all([
      this.prisma.truck.findUnique({
        where: { id: truckId },
        select: { plate: true, currentDriverId: true },
      }),
      this.prisma.user.findUnique({
        where: { id: managerId },
        select: { firstName: true, lastName: true },
      }),
    ]);
    if (!truck?.currentDriverId) return;

    const activeTrip = await this.prisma.trip.findFirst({
      where: {
        truckId,
        companyId,
        deletedAt: null,
        status: { in: [...ACTIVE_STATUSES] },
      },
      orderBy: { createdAt: 'desc' },
      select: { id: true, managerId: true },
    });

    if (activeTrip) {
      const systemMessage = await this.sessions.postSystemMessage(
        activeTrip.id,
        'sys.managerAssigned',
        { plate: truck.plate, name: fullName(manager) || '—' },
        triggeredById,
      );
      if (systemMessage) {
        this.gateway.server.to(activeTrip.id).emit('newMessage', systemMessage);

        const signal = { tripId: activeTrip.id, truckId };
        if (truck.currentDriverId !== triggeredById) {
          this.gateway.server
            .to(truck.currentDriverId)
            .emit('tripUnreadChanged', signal);
        }
        if (activeTrip.managerId !== triggeredById) {
          this.gateway.server
            .to(activeTrip.managerId)
            .emit('tripUnreadChanged', signal);
        }
        this.gateway.server
          .to(`company-admin-${companyId}`)
          .emit('tripUnreadChanged', signal);
      }
    }

    // Пуш іде навіть без активного рейсу — водій має знати, до кого тепер
    // звертатись, ще до того як з'явиться завантаження.
    await this.push.sendLocalizedToUsers(
      [truck.currentDriverId],
      (lang) => ({
        title: t(lang, 'push.managerChanged'),
        body: t(lang, 'push.newManager', {
          name: fullName(manager) || t(lang, 'push.noName'),
        }),
      }),
      { data: { type: 'MANAGER_CHANGED', truckId, managerId } },
    );
  }

  /**
   * Переносить один рейс на вказану машину: міняє машину й водія, скидає
   * статус на ASSIGNED (новий водій підтверджує рейс так само, як новий),
   * закриває чат-сесію попереднього водія і відкриває нову з системним рядком.
   */
  private async moveTripToTruck(
    tripId: string,
    truckId: string,
    newDriverId: string,
    previousDriverId: string,
    triggeredById: string,
    companyId: string,
  ) {
    const updated = await this.prisma.trip.update({
      where: { id: tripId },
      // Only the truck (and its driver) change: the trip keeps its status —
      // a load moved to another truck on the road is still loaded.
      data: { truckId, driverId: newDriverId },
      include: tripInclude,
    });
    return this.afterTripMoved(
      updated,
      newDriverId,
      previousDriverId,
      triggeredById,
      companyId,
    );
  }

  /**
   * Третя машина для REASSIGN: з тієї ж компанії, активна, з водієм, не
   * цільова й не вихідна, і без власного активного рейсу. Ланцюжок
   * перенесень не будуємо — зайняту машину відхиляємо.
   */
  private async resolveReassignTruck(
    truckId: string | undefined,
    companyId: string,
    forbiddenIds: string[],
  ) {
    if (!truckId || forbiddenIds.includes(truckId)) {
      throw new BadRequestException('errors.reassignTruckInvalid');
    }
    const truck = await this.prisma.truck.findFirst({
      where: { id: truckId, companyId, isActive: true },
      select: { id: true, plate: true, currentDriverId: true },
    });
    if (!truck) throw new NotFoundException('errors.truckNotFound');
    if (!truck.currentDriverId) {
      throw new BadRequestException('errors.truckHasNoDriver');
    }
    const busy = await this.prisma.trip.findFirst({
      where: {
        truckId: truck.id,
        companyId,
        deletedAt: null,
        status: { in: [...ACTIVE_STATUSES] },
      },
      select: {
        id: true,
        title: true,
        orderNumber: true,
        status: true,
        atUnloading: true,
      },
      orderBy: { createdAt: 'desc' },
    });
    if (busy) {
      throw new ConflictException({
        code: 'REASSIGN_TRUCK_BUSY',
        message: 'errors.reassignTruckBusy',
        trip: busy,
      });
    }
    return {
      id: truck.id,
      plate: truck.plate,
      currentDriverId: truck.currentDriverId,
    };
  }

  /** Побічні ефекти вже записаного перенесення: чат, пуші, сокети. */
  private async afterTripMoved(
    updated: Prisma.TripGetPayload<{ include: typeof tripInclude }>,
    newDriverId: string,
    previousDriverId: string,
    triggeredById: string,
    companyId: string,
  ) {
    const tripId = updated.id;
    const truckId = updated.truckId;
    // Сесію чіпаємо ПІСЛЯ оновлення рейсу: системний рядок бере номер машини
    // з бази, і він має бути вже новий.
    const { systemMessage } = await this.sessions.closeAndOpenNew(
      tripId,
      'TRUCK_CHANGED',
      newDriverId,
      updated.managerId,
      triggeredById,
    );

    // Пуш новому водієві. Рейс, якого ще не прийняли, — NEW_TRIP: застосунок
    // водія показує його з кнопкою «ОК», яка переводить рейс в ACCEPTED.
    // Рейс, що вже в роботі, зберігає статус, тож «ОК → ACCEPTED» відкотив би
    // його назад: для нього інший тип, який застосунок показує як звичайне
    // повідомлення.
    const loadingStop = updated.stops.find((s) => s.type === 'LOADING');
    const address = loadingStop?.address?.trim();
    await this.push.sendLocalizedToUsers(
      [newDriverId],
      (lang) => ({
        title: t(lang, 'push.newLoading'),
        body: address ? address : updated.title,
      }),
      {
        data: {
          type: updated.status === 'ASSIGNED' ? 'NEW_TRIP' : 'TRUCK_CHANGED',
          tripId,
          truckId,
        },
      },
    );

    // The previous driver's live sockets must leave the trip room.
    if (previousDriverId && previousDriverId !== newDriverId) {
      this.gateway.server.in(previousDriverId).socketsLeave(tripId);
    }
    this.emitTripUpdated(tripId, companyId, newDriverId);
    // І менеджеру рейсу — у нього змінився трак під завантаженням, а разом з
    // ним і те, що він бачить у панелі машини.
    this.gateway.server.to(updated.managerId).emit('tripUpdated', { tripId });
    // Старому водієві теж — щоб рейс зник з його списку без перезаходу, а
    // лічильник непрочитаного по ньому перерахувався (рейс більше не його).
    if (previousDriverId && previousDriverId !== newDriverId) {
      this.gateway.server.to(previousDriverId).emit('tripUpdated', { tripId });
      this.gateway.server
        .to(previousDriverId)
        .emit('tripUnreadChanged', { tripId, truckId });
    }

    if (systemMessage) {
      this.gateway.server.to(tripId).emit('newMessage', systemMessage);
      this.gateway.server
        .to(`company-${companyId}`)
        .emit('newMessage', systemMessage);

      const signal = { tripId, truckId };
      if (newDriverId !== triggeredById) {
        this.gateway.server.to(newDriverId).emit('tripUnreadChanged', signal);
      }
      if (updated.managerId !== triggeredById) {
        this.gateway.server
          .to(updated.managerId)
          .emit('tripUnreadChanged', signal);
      }
      this.gateway.server
        .to(`company-admin-${companyId}`)
        .emit('tripUnreadChanged', signal);
    }

    return updated;
  }

  /** Reassign an existing trip to a different manager. */
  async assignManager(
    id: string,
    companyId: string,
    managerId: string,
    triggeredById: string,
  ) {
    const trip = await this.prisma.trip.findFirst({
      where: { id, companyId, deletedAt: null },
    });
    if (!trip) throw new NotFoundException('errors.tripNotFound');
    await assertUserInCompany(
      this.prisma,
      managerId,
      trip.companyId,
      MANAGER_ROLES,
      'errors.managerNotFound',
    );

    const managerChanged = trip.managerId !== managerId;

    const updated = await this.prisma.trip.update({
      where: { id },
      data: { managerId },
      include: tripInclude,
    });

    if (managerChanged) {
      const { systemMessage } = await this.sessions.closeAndOpenNew(
        id,
        'MANAGER_CHANGED',
        trip.driverId,
        managerId,
        triggeredById,
      );
      this.emitTripUpdated(id, trip.companyId, trip.driverId);
      if (systemMessage) {
        this.gateway.server.to(id).emit('newMessage', systemMessage);
      }

      // Invalidate the unread badge for the driver + new manager in real time
      // — the manager-change system message is a fresh unread for them, so we
      // mirror the normal-message fan-out (which the badge relies on). Without
      // this the driver's bell only caught up on the next 20s poll, so it
      // looked like reading the chat didn't reset it. Skip whoever triggered
      // the change (no unread for self); ADMIN/TEAMLEAD get it via their room.
      const unreadSignal = { tripId: id };
      if (trip.driverId && trip.driverId !== triggeredById) {
        this.gateway.server
          .to(trip.driverId)
          .emit('tripUnreadChanged', unreadSignal);
      }
      if (managerId !== triggeredById) {
        this.gateway.server
          .to(managerId)
          .emit('tripUnreadChanged', unreadSignal);
      }
      if (trip.companyId) {
        this.gateway.server
          .to(`company-admin-${trip.companyId}`)
          .emit('tripUnreadChanged', unreadSignal);
      }

      // Push to the new manager (they now own this trip) and to the driver
      // (their counterpart changed). The in-chat system message is great
      // when the user has the chat open; a push is what gets attention when
      // they don't. Don't notify the previous manager — they lost access
      // and pinging them would be noise.
      const [newManager] = await Promise.all([
        this.prisma.user.findUnique({
          where: { id: managerId },
          select: { firstName: true, lastName: true, avatar: true },
        }),
        this.push.sendLocalizedToUsers(
          [managerId],
          (lang) => ({
            title: t(lang, 'push.tripAssigned'),
            body: updated.title,
          }),
          {
            data: {
              type: 'MANAGER_ASSIGNED_TRIP',
              tripId: id,
              truckId: updated.truckId,
            },
          },
        ),
      ]);

      if (trip.driverId) {
        await this.push.sendLocalizedToUsers(
          [trip.driverId],
          (lang) => ({
            title: t(lang, 'push.managerChanged'),
            body: t(lang, 'push.newManager', {
              name: fullName(newManager) || t(lang, 'push.noName'),
            }),
          }),
          {
            data: {
              type: 'MANAGER_CHANGED',
              tripId: id,
              managerId,
            },
          },
        );
      }

      // The previous manager lost this trip — tell them, and who took over.
      if (trip.managerId && trip.managerId !== managerId) {
        await this.push.sendLocalizedToUsers(
          [trip.managerId],
          (lang) => ({
            title: t(lang, 'push.tripUnassignedTitle', {
              title: updated.title,
            }),
            body: t(lang, 'push.unassignedNewManager', {
              manager: fullName(newManager) || t(lang, 'push.noName'),
            }),
          }),
          {
            data: {
              type: 'MANAGER_REMOVED_TRIP',
              tripId: id,
              truckId: updated.truckId,
            },
          },
        );
      }
    }

    return updated;
  }

  // Read-side wrappers around TripChatSessionsService — let the controller
  // depend only on TripsService, keeping module dependencies symmetric.
  async getChatArchive(
    tripId: string,
    companyId: string,
    requester: { id: string; role: string },
  ) {
    await this.findOne(tripId, companyId, undefined, { includeDeleted: true });
    return this.sessions.findArchived(tripId, requester);
  }

  async getSessionMessages(
    sessionId: string,
    requester: { id: string; role: string },
  ) {
    return this.sessions.findMessagesBySession(sessionId, requester);
  }

  async driverUpdateStatus(id: string, driverId: string, dto: UpdateTripDto) {
    const trip = await this.prisma.trip.findFirst({
      where: {
        id,
        driverId,
        deletedAt: null,
        ...driverStillInCompany(driverId),
      },
    });
    if (!trip) throw new ForbiddenException('errors.noAccessTrip');
    const data = await this.statusData(trip, dto);
    const updated = await this.prisma.trip.update({
      where: { id },
      data: { ...data, ...departResetFor(dto.status) },
      include: {
        truck: { select: { plate: true } },
        driver: { select: { firstName: true, lastName: true } },
      },
    });
    await this.recordStatusEvent(
      trip,
      dto.status,
      { id: driverId, role: 'DRIVER' },
      data.atUnloading,
    );
    // Driver changed it themselves (their app updates optimistically); push
    // to the company room + trip room so web managers see it live.
    this.emitTripUpdated(id, trip.companyId, null);

    // Tell the trip's manager — push for the phone, socket for web/desktop
    // (colored by status there). Reads e.g. "AB1234 · NL → DE: On Way".
    if (trip.managerId && dto.status) {
      this.notifyManager(trip.managerId, {
        kind: 'STATUS',
        tripId: id,
        truckId: trip.truckId,
        title: trip.title,
        plate: updated.truck?.plate ?? '',
        driverName: fullName(updated.driver),
        status: dto.status,
        atUnloading: data.atUnloading,
      });
    }
    if (dto.status) await this.afterStatusChange(driverId, dto.status);
    return updated;
  }

  // ─── "Are we heading to loading?" ────────────────────────────────────────
  //
  // Once a driver has accepted a trip and has nothing else in progress, ask
  // them to set off: Yes → ON_WAY; No (or no answer) → ask again in 20 min;
  // after the 3rd unanswered / "No" the manager is told and we stop.
  // Triggered when a trip becomes ACCEPTED (driver idle) or when the load in
  // progress is DELIVERED (the next accepted one is up).

  private async afterStatusChange(driverId: string, status: TripStatus) {
    if (status !== 'ACCEPTED' && status !== 'DELIVERED') return;
    try {
      const current = await this.findMyActiveTrip(driverId);
      if (
        current &&
        current.status === 'ACCEPTED' &&
        current.departPromptCount === 0 &&
        !current.departPromptAt
      ) {
        await this.sendDepartPrompt(current);
      }
    } catch (e) {
      this.logger.warn(`depart prompt failed: ${(e as Error).message}`);
    }
  }

  private async sendDepartPrompt(trip: {
    id: string;
    title: string;
    driverId: string;
    truckId: string;
    departPromptCount: number;
    stops?: { type: string; address: string | null }[];
  }) {
    // Numbers each ask, so the app can drop copies of the SAME question
    // (push + socket, answered on the banner …) but still show a re-ask.
    const promptNo = trip.departPromptCount + 1;
    // Claim this ask atomically: only the caller that moves the counter from
    // N to N+1 sends it. Two "accepted" requests at once (banner button +
    // in-app OK, a retried request) or the cron on two instances during a
    // deploy each read N and both asked — the driver got the question twice.
    const claimed = await this.prisma.trip.updateMany({
      where: {
        id: trip.id,
        departPromptCount: trip.departPromptCount,
        status: 'ACCEPTED',
        deletedAt: null,
      },
      data: {
        departPromptCount: promptNo,
        // Next check: re-ask (or give up) if there's no "Yes" by then.
        departPromptAt: new Date(Date.now() + DEPART_RETRY_MS),
      },
    });
    if (claimed.count === 0) return;
    const summary = tripSummary(trip);
    // Socket → in-app modal when the app is open (push may be DND-silenced).
    this.gateway.server.to(trip.driverId).emit('departPrompt', {
      tripId: trip.id,
      title: trip.title,
      body: summary,
      promptNo,
    });
    await this.push.sendLocalizedToUsers(
      [trip.driverId],
      (lang) => ({ title: t(lang, 'push.departTitle'), body: summary }),
      {
        // The `departPrompt` socket event above already asks in-app.
        whenActive: 'skip',
        categoryId: 'DEPART',
        data: {
          type: 'DEPART_PROMPT',
          tripId: trip.id,
          truckId: trip.truckId,
          title: trip.title,
          promptNo,
        },
      },
    );
  }

  async answerDepart(id: string, driverId: string, depart: boolean) {
    const trip = await this.prisma.trip.findFirst({
      where: {
        id,
        driverId,
        deletedAt: null,
        ...driverStillInCompany(driverId),
      },
      include: { truck: { select: { plate: true } } },
    });
    if (!trip) throw new ForbiddenException('errors.noAccessTrip');
    // Already on the way (answered on another device, or manager moved it).
    if (trip.status !== 'ACCEPTED') return { status: trip.status };

    if (depart) {
      return this.driverUpdateStatus(id, driverId, { status: 'ON_WAY' });
    }
    if (trip.departPromptCount >= DEPART_MAX_PROMPTS) {
      await this.giveUpDepartPrompt(trip);
    } else {
      await this.prisma.trip.update({
        where: { id },
        data: { departPromptAt: new Date(Date.now() + DEPART_RETRY_MS) },
      });
    }
    return { status: trip.status };
  }

  private async giveUpDepartPrompt(trip: {
    id: string;
    title: string;
    truckId: string;
    managerId: string;
    driverId: string;
    truck?: { plate: string } | null;
  }) {
    // Claim the give-up: only the call that clears `departPromptAt` tells the
    // manager. The cron on a second instance (deploy overlap), or "No" tapped
    // on two devices, finds it already null → count 0 → no second notice.
    const claimed = await this.prisma.trip.updateMany({
      where: { id: trip.id, departPromptAt: { not: null } },
      data: { departPromptAt: null },
    });
    if (claimed.count === 0) return;
    const driver = await this.prisma.user.findUnique({
      where: { id: trip.driverId },
      select: { firstName: true, lastName: true },
    });
    this.notifyManager(trip.managerId, {
      kind: 'NOT_DEPARTED',
      tripId: trip.id,
      truckId: trip.truckId,
      title: trip.title,
      plate: trip.truck?.plate ?? '',
      driverName: fullName(driver),
      status: 'ACCEPTED',
    });
  }

  /** Once a minute: re-ask drivers who haven't said "Yes" within 20 min. */
  @Cron('* * * * *')
  async checkDepartPrompts() {
    const due = await this.prisma.trip.findMany({
      where: {
        deletedAt: null,
        status: 'ACCEPTED',
        departPromptAt: { lte: new Date() },
      },
      include: {
        truck: { select: { plate: true } },
        stops: { orderBy: { order: 'asc' } },
      },
    });
    for (const trip of due) {
      try {
        // Another load became current meanwhile (e.g. the manager moved
        // things around) — stand down; it's asked again when it's up.
        const current = await this.findMyActiveTrip(trip.driverId);
        if (current?.id !== trip.id) {
          await this.prisma.trip.update({
            where: { id: trip.id },
            data: { departPromptAt: null, departPromptCount: 0 },
          });
          continue;
        }
        if (trip.departPromptCount >= DEPART_MAX_PROMPTS) {
          await this.giveUpDepartPrompt(trip);
        } else {
          await this.sendDepartPrompt(trip);
        }
      } catch (e) {
        this.logger.error(`depart re-prompt failed for ${trip.id}`, e as Error);
      }
    }
  }

  /**
   * Trip news for its manager: push (phone) + socket `tripStatusNotice`
   * (web / desktop banner, colored by status). `NOT_DEPARTED` = the driver
   * did not confirm setting off after the last reminder.
   */
  private notifyManager(
    managerId: string,
    n: {
      kind: 'STATUS' | 'NOT_DEPARTED';
      tripId: string;
      truckId: string;
      title: string;
      plate: string;
      driverName: string;
      status: TripStatus;
      /** With ON_SITE: at the unloading place. */
      atUnloading?: boolean;
    },
  ) {
    this.gateway.server.to(managerId).emit('tripStatusNotice', n);
    void this.push.sendLocalizedToUsers(
      [managerId],
      (lang) =>
        n.kind === 'NOT_DEPARTED'
          ? {
              title: t(lang, 'push.notDepartedTitle'),
              body: t(lang, 'push.notDepartedBody', {
                plate: n.plate,
                title: n.title,
              }),
            }
          : {
              title: t(lang, 'push.tripStatusTitle'),
              body: t(lang, 'push.tripStatusBody', {
                plate: n.plate,
                title: n.title,
                status: t(lang, tripStatusKey(n.status, n.atUnloading)),
              }),
            },
      {
        // The `tripStatusNotice` banner above already shows it in-app.
        whenActive: 'skip',
        data: {
          type: n.kind === 'NOT_DEPARTED' ? 'TRIP_NOT_DEPARTED' : 'TRIP_STATUS',
          tripId: n.tripId,
          truckId: n.truckId,
          status: n.status,
          title: n.title,
        },
      },
    );
  }

  /**
   * Marks a trip "Deleted". The row, its chat and its files stay: a trip
   * carries the transport record — messages, documents, chat history — which
   * the privacy policy promises to keep for the employing company, and which
   * account deletion deliberately anonymises rather than destroys.
   *
   * A deleted trip stays in the trip lists and its chat stays readable for
   * the managers and the driver, but it is read-only and not a live load:
   * every *active / current / queue / unread / stats / write* path still
   * filters `deletedAt: null`. The UI says "deleted" (greyed, badge) and the
   * manager can restore it (`restore`).
   *
   * Only the manager currently assigned to the *truck* may delete (or restore)
   * its trips; teamleads and admins may do any. Enforced here rather than in
   * the controller because the UI is not the only caller.
   *
   * Note the check is on the truck's manager, not the trip's: a trip keeps
   * the manager who created it, while responsibility follows whoever holds
   * the truck now.
   */
  async remove(
    id: string,
    companyId: string,
    actor: { id: string; role: string },
  ) {
    const trip = await this.findOne(id, companyId);
    await this.assertMayDelete(trip.truckId, actor);

    await this.prisma.trip.update({
      where: { id },
      data: { deletedAt: new Date(), deletedById: actor.id },
    });
    this.emitTripUpdated(id, trip.companyId, trip.driverId);
    return { message: `Trip ${trip.title} deleted!` };
  }

  /** "Restore trip": clears the deleted flag, same rights as deleting. */
  async restore(
    id: string,
    companyId: string,
    actor: { id: string; role: string },
  ) {
    const trip = await this.findOne(id, companyId, undefined, {
      includeDeleted: true,
    });
    if (!trip.deletedAt) return trip;
    await this.assertMayDelete(trip.truckId, actor);

    await this.prisma.trip.update({
      where: { id },
      data: { deletedAt: null, deletedById: null },
    });
    this.emitTripUpdated(id, trip.companyId, trip.driverId);
    return this.findOne(id, companyId);
  }

  private async assertMayDelete(
    truckId: string,
    actor: { id: string; role: string },
  ) {
    if (actor.role !== 'MANAGER') return;
    const truck = await this.prisma.truck.findUnique({
      where: { id: truckId },
      select: { managerId: true },
    });
    if (truck?.managerId !== actor.id) {
      throw new ForbiddenException('errors.cannotDeleteTrip');
    }
  }

  async broadcastToMyTrucks(
    userId: string,
    companyId: string,
    content: string,
  ) {
    const trips = await this.prisma.trip.findMany({
      where: {
        companyId,
        deletedAt: null,
        status: { in: [...ACTIVE_STATUSES] },
        truck: { managerId: userId },
      },
      include: { truck: { select: { plate: true } } },
    });

    const results = await Promise.all(
      trips.map(async (trip) => {
        const session = await this.sessions.getActiveSession(trip.id);
        if (!session) return null;
        const message = await this.prisma.message.create({
          data: {
            tripId: trip.id,
            sessionId: session.id,
            senderId: userId,
            content,
          },
          include: {
            sender: {
              select: {
                id: true,
                firstName: true,
                lastName: true,
                avatar: true,
                status: true,
                statusUntil: true,
                lastSeenAt: true,
                role: true,
              },
            },
            // Driver's realtime handler drops any message whose `session`
            // doesn't include them — so the broadcast payload MUST carry it,
            // otherwise it only appears after a reload.
            session: { select: { driverId: true, managerId: true } },
          },
        });
        this.gateway.server.to(trip.id).emit('newMessage', message);
        // Fan out the lightweight unread signal to the driver's personal room
        // so their bell / trip list updates live even when the chat isn't open
        // (mirrors the normal send path in MessagesGateway). Without this a
        // broadcast only showed up after an app reload.
        if (trip.driverId && trip.driverId !== userId) {
          this.gateway.server
            .to(trip.driverId)
            .emit('tripUnreadChanged', { tripId: trip.id });
        }

        // Push unless the driver is using the app (then the socket already
        // shows the message in real time — `whenActive: 'skip'`).
        if (trip.driverId && trip.driverId !== userId) {
          void (async () => {
            const senderName = fullName(message.sender);
            await this.push.sendLocalizedToUsers(
              [trip.driverId],
              (lang) => ({
                title: pushTitle.trip(
                  trip.truck?.plate,
                  senderName,
                  t(lang, 'push.newMessage'),
                ),
                body: content.slice(0, 200),
              }),
              {
                sound: 'push_message.mp3',
                channelId: 'chat',
                whenActive: 'skip',
                tag: chatTag.trip(trip.id),
                data: {
                  type: 'MESSAGE',
                  tripId: trip.id,
                  truckId: trip.truckId,
                  messageId: message.id,
                },
              },
            );
          })();
        }
        return message;
      }),
    );

    return { sent: results.filter(Boolean).length };
  }
}
