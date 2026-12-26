import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from 'src/prisma/prisma.service';
import { isoOrUndefined } from '../common/utils/iso-time';
import { CreateTruckDto } from './dto/create-truck.dto';
import { UpdateTruckDto } from './dto/update-truck.dto';
import { CreateTruckNoteDto } from './dto/create-truck-note.dto';
import { TripChatSessionsService } from '../messages/trip-chat-sessions.service';
import { MessagesGateway } from '../messages/messages.gateway';
import { PushService } from '../push/push.service';
import { fullName } from '../common/utils/full-name';
import { t } from '../i18n/i18n';
import { withCurrentTripOnly } from '../trips/trip-order';
import {
  assertUserInCompany,
  isDriversCurrentTruck,
  MANAGER_ROLES,
} from '../common/utils/access';

const ACTIVE_TRIP_STATUSES = [
  'ASSIGNED',
  'ACCEPTED',
  'ON_WAY',
  'ON_SITE',
  'LOADED',
] as const;

// "AB 1234-CD" and "ab1234cd" are the same plate.
const normalizePlate = (plate: string) =>
  plate.toUpperCase().replace(/[\s\-_.]/g, '');

/** Who reads / writes truck notes — drivers get their current truck only. */
type NoteViewer = { id: string; role?: string };

@Injectable()
export class TrucksService {
  constructor(
    private prisma: PrismaService,
    private sessions: TripChatSessionsService,
    private gateway: MessagesGateway,
    private push: PushService,
  ) {}

  async create(companyId: string, dto: CreateTruckDto) {
    // Plates are stored upper-case ("ab 1234" → "AB 1234").
    const plate = dto.plate.trim().toUpperCase();
    await this.assertPlateFree(companyId, plate);
    await this.assertRefs(companyId, dto);
    return this.prisma.truck.create({
      data: {
        ...dto,
        plate,
        companyId,
      },
    });
  }

  /** Driver / manager ids from the body must belong to the truck's company. */
  private async assertRefs(
    companyId: string,
    dto: { currentDriverId?: string | null; managerId?: string | null },
  ) {
    if (dto.currentDriverId) {
      await assertUserInCompany(
        this.prisma,
        dto.currentDriverId,
        companyId,
        ['DRIVER'],
        'errors.driverNotFound',
      );
    }
    if (dto.managerId) {
      await assertUserInCompany(
        this.prisma,
        dto.managerId,
        companyId,
        MANAGER_ROLES,
        'errors.managerNotFound',
      );
    }
  }

  /**
   * One plate per company — deactivated trucks included, so re-adding a
   * truck points the user to "activate" instead of creating a twin.
   * Compared normalized (case / spaces / dashes ignored); a company has few
   * enough trucks to do it in memory.
   */
  private async assertPlateFree(
    companyId: string,
    plate: string,
    excludeTruckId?: string,
  ) {
    const wanted = normalizePlate(plate);
    const trucks = await this.prisma.truck.findMany({
      where: { companyId, ...(excludeTruckId && { id: { not: excludeTruckId } }) },
      select: { id: true, plate: true, isActive: true },
    });
    const existing = trucks.find((t) => normalizePlate(t.plate) === wanted);
    if (existing) {
      throw new ConflictException({
        code: 'TRUCK_PLATE_EXISTS',
        message: 'errors.truckPlateExists',
        truck: existing,
      });
    }
  }

  async findAll(companyId: string) {
    const trucks = await this.prisma.truck.findMany({
      where: { companyId, isActive: true },
      include: {
        currentDriver: {
          select: { id: true, firstName: true, lastName: true, avatar: true, status: true, statusUntil: true, lastSeenAt: true, phone: true },
        },
        manager: {
          select: { id: true, firstName: true, lastName: true, avatar: true },
        },
        truckNotes: {
          orderBy: { createdAt: 'desc' },
          take: 1,
          select: { content: true, createdAt: true },
        },
        // Активний тріп (не DELIVERED) — щоб загальний список показував статус
        // рейсу так само, як My Trucks. 0 або 1 елемент.
        trips: {
          where: {
            deletedAt: null,
            status: { in: ['ASSIGNED', 'ACCEPTED', 'ON_WAY', 'ON_SITE', 'LOADED'] },
          },
          // All open trips; withCurrentTripOnly keeps the one in progress.
          select: { id: true, status: true, atUnloading: true, createdAt: true },
        },
      },
    });
    return trucks.map(withCurrentTripOnly);
  }

  async findOne(id: string, companyId: string) {
    const truck = await this.prisma.truck.findFirst({
      where: { id, companyId },
      include: {
        currentDriver: {
          select: { id: true, firstName: true, lastName: true, avatar: true, status: true, statusUntil: true, lastSeenAt: true, phone: true },
        },
        manager: {
          select: { id: true, firstName: true, lastName: true, avatar: true },
        },
        // Активний тріп (не DELIVERED) — деталь траку бере з нього activeTripId.
        trips: {
          where: {
            deletedAt: null,
            status: { in: ['ASSIGNED', 'ACCEPTED', 'ON_WAY', 'ON_SITE', 'LOADED'] },
          },
          // All open trips; withCurrentTripOnly keeps the one in progress.
          select: { id: true, status: true, atUnloading: true, createdAt: true },
        },
      },
    });
    if (!truck) throw new NotFoundException('errors.truckNotFound');
    return withCurrentTripOnly(truck);
  }

  async update(
    id: string,
    companyId: string,
    dto: UpdateTruckDto,
    triggeredById: string,
  ) {
    const oldTruck = await this.findOne(id, companyId);
    await this.assertRefs(oldTruck.companyId, dto);
    if (dto.plate !== undefined) {
      dto.plate = dto.plate.trim().toUpperCase();
      await this.assertPlateFree(companyId, dto.plate, id);
    }

    // Якщо новий водій вже закріплений за іншою вантажівкою — спершу
    // звільнюємо стару (currentDriverId @unique забороняє два посилання
    // на одного водія, тож без цього кроку Prisma кине помилку).
    let detachedFromTruckId: string | null = null;
    if (
      dto.currentDriverId !== undefined &&
      dto.currentDriverId !== null &&
      dto.currentDriverId !== oldTruck.currentDriverId
    ) {
      const previousTruck = await this.prisma.truck.findFirst({
        where: {
          currentDriverId: dto.currentDriverId,
          id: { not: id },
        },
        select: { id: true },
      });
      if (previousTruck) {
        await this.prisma.truck.update({
          where: { id: previousTruck.id },
          data: { currentDriverId: null },
        });
        detachedFromTruckId = previousTruck.id;
      }
    }

    const updated = await this.prisma.truck.update({
      where: { id },
      data: dto,
    });

    // Push the change to everyone who needs to refresh: the company room
    // (so managers' truck lists update) and the driver's personal room
    // (so the mobile app drops/picks up the truck immediately).
    const driverChanged =
      dto.currentDriverId !== undefined &&
      dto.currentDriverId !== oldTruck.currentDriverId;
    if (driverChanged || detachedFromTruckId) {
      const payload = {
        truckId: id,
        previousTruckId: detachedFromTruckId,
        newDriverId: dto.currentDriverId ?? null,
        previousDriverId: oldTruck.currentDriverId ?? null,
      };
      this.gateway.server
        .to(`company-${companyId}`)
        .emit('truckChanged', payload);
      // Also target the driver's personal room (mobile app stays connected
      // here even when the chat screen isn't open).
      if (oldTruck.currentDriverId) {
        this.gateway.server
          .to(oldTruck.currentDriverId)
          .emit('truckChanged', payload);
      }
      if (dto.currentDriverId) {
        this.gateway.server
          .to(dto.currentDriverId)
          .emit('truckChanged', payload);
      }

      // Push: notify the newly assigned driver (mobile app may be in
      // background or closed — websocket alone won't reach them). No
      // categoryId — when the system banner shows it's a plain notice;
      // the foreground modal lives entirely on the client.
      if (driverChanged && dto.currentDriverId) {
        await this.push.sendLocalizedToUsers(
          [dto.currentDriverId],
          (lang) => ({
            title: t(lang, 'push.truckAssignment'),
            body: t(lang, 'push.assignedToTruck', { plate: updated.plate }),
          }),
          {
            data: {
              type: 'TRUCK_REASSIGNED',
              truckId: id,
              plate: updated.plate,
            },
          },
        );
      }

      // The driver who previously held THIS truck lost it — either detached
      // outright (currentDriverId → null) or replaced by someone else. The
      // assign branch above only reaches the new driver, so without this the
      // removed one gets a silent websocket repaint and no push.
      if (
        driverChanged &&
        oldTruck.currentDriverId &&
        oldTruck.currentDriverId !== dto.currentDriverId
      ) {
        await this.push.sendLocalizedToUsers(
          [oldTruck.currentDriverId],
          (lang) => ({
            title: t(lang, 'push.truckUnassignedTitle', { plate: updated.plate }),
            body: t(lang, 'push.driverUnassignedBody'),
          }),
          {
            data: {
              type: 'TRUCK_UNASSIGNED',
              truckId: id,
              plate: updated.plate,
            },
          },
        );
      }
    }

    // Якщо менеджер вантажівки змінився — синхронізуємо це з активними
    // тріпами (Trip.managerId) і закриваємо/відкриваємо чат-сесії, щоб
    // новий менеджер бачив чистий чат, а стара переписка лишилась в архіві.
    const managerChanged =
      dto.managerId !== undefined &&
      dto.managerId !== oldTruck.managerId &&
      dto.managerId !== null;

    // Push truckChanged on manager swap too — drivers' mobile app shows
    // the new manager in the drawer, other web managers see the new
    // assignment in their truck list, all without manual refresh.
    if (managerChanged) {
      const payload = {
        truckId: id,
        previousTruckId: null as string | null,
        newDriverId: oldTruck.currentDriverId ?? null,
        previousDriverId: oldTruck.currentDriverId ?? null,
      };
      this.gateway.server
        .to(`company-${companyId}`)
        .emit('truckChanged', payload);
      if (oldTruck.currentDriverId) {
        this.gateway.server
          .to(oldTruck.currentDriverId)
          .emit('truckChanged', payload);
      }
    }

    if (managerChanged) {
      const newManagerId = dto.managerId as string;

      // Push to the new manager — they need to know they've got a truck
      // landed on their plate (without this they only learn from staring
      // at the web UI). And to the driver — their counterpart changed.
      const [newManager] = await Promise.all([
        this.prisma.user.findUnique({
          where: { id: newManagerId },
          select: { firstName: true, lastName: true, avatar: true },
        }),
        this.push.sendLocalizedToUsers(
          [newManagerId],
          (lang) => ({
            title: t(lang, 'push.truckAssignment'),
            body: t(lang, 'push.assignedTruck', { plate: updated.plate }),
          }),
          {
            data: {
              type: 'MANAGER_ASSIGNED_TRUCK',
              truckId: id,
              plate: updated.plate,
            },
          },
        ),
      ]);

      if (oldTruck.currentDriverId) {
        await this.push.sendLocalizedToUsers(
          [oldTruck.currentDriverId],
          (lang) => ({
            title: t(lang, 'push.managerChanged'),
            body: t(lang, 'push.newManager', {
              name: fullName(newManager) || t(lang, 'push.noName'),
            }),
          }),
          {
            data: {
              type: 'MANAGER_CHANGED',
              truckId: id,
              managerId: newManagerId,
            },
          },
        );
      }

      // The previous manager lost this truck — tell them, and who took over.
      if (oldTruck.managerId && oldTruck.managerId !== newManagerId) {
        await this.push.sendLocalizedToUsers(
          [oldTruck.managerId],
          (lang) => ({
            title: t(lang, 'push.truckUnassignedTitle', { plate: updated.plate }),
            body: t(lang, 'push.unassignedNewManager', {
              manager: fullName(newManager) || t(lang, 'push.noName'),
            }),
          }),
          { data: { type: 'MANAGER_REMOVED_TRUCK', truckId: id, plate: updated.plate } },
        );
      }

      const activeTrips = await this.prisma.trip.findMany({
        where: {
          truckId: id,
          deletedAt: null,
          status: { in: [...ACTIVE_TRIP_STATUSES] },
        },
        select: { id: true, driverId: true, managerId: true },
      });

      for (const trip of activeTrips) {
        if (trip.managerId === newManagerId) continue;
        await this.prisma.trip.update({
          where: { id: trip.id },
          data: { managerId: newManagerId },
        });
        const { systemMessage } = await this.sessions.closeAndOpenNew(
          trip.id,
          'MANAGER_CHANGED',
          trip.driverId,
          newManagerId,
          triggeredById,
        );
        this.gateway.server.to(trip.id).emit('tripUpdated', { tripId: trip.id });
        this.gateway.server
          .to(`company-${companyId}`)
          .emit('tripUpdated', { tripId: trip.id });
        if (systemMessage) {
          this.gateway.server.to(trip.id).emit('newMessage', systemMessage);
          this.gateway.server
            .to(`company-${companyId}`)
            .emit('newMessage', systemMessage);
          // Refresh the bell/badges of the trip's participants — the system
          // message is a fresh unread for them (skip whoever triggered it).
          const signal = { tripId: trip.id, truckId: id };
          if (newManagerId !== triggeredById) {
            this.gateway.server.to(newManagerId).emit('tripUnreadChanged', signal);
          }
          if (trip.driverId && trip.driverId !== triggeredById) {
            this.gateway.server.to(trip.driverId).emit('tripUnreadChanged', signal);
          }
          this.gateway.server
            .to(`company-admin-${companyId}`)
            .emit('tripUnreadChanged', signal);
        }
      }
    }

    return updated;
  }

  /** Returns the truck currently assigned to a driver (driver-side endpoint). */
  async findDriverTruck(driverId: string) {
    return this.prisma.truck.findFirst({
      where: { currentDriverId: driverId, isActive: true },
      include: {
        manager: {
          select: { id: true, firstName: true, lastName: true, avatar: true, status: true, statusUntil: true, lastSeenAt: true, phone: true,  },
        },
        truckNotes: {
          orderBy: { createdAt: 'desc' },
          include: {
            user: { select: { id: true, firstName: true, lastName: true, avatar: true, status: true, statusUntil: true, lastSeenAt: true, role: true } },
          },
        },
      },
    });
  }

  async findMyTrucks(userId: string, companyId: string) {
    const trucks = await this.prisma.truck.findMany({
      where: { companyId, isActive: true, managerId: userId },
      include: {
        currentDriver: {
          // lastSeenAt → "last in the app 2 h ago" next to the driver's status.
          select: { id: true, firstName: true, lastName: true, avatar: true, status: true, statusUntil: true, phone: true, lastSeenAt: true },
        },
        truckNotes: {
          orderBy: { createdAt: 'desc' },
          take: 1,
          select: { content: true, createdAt: true },
        },
        // Активний тріп (не DELIVERED) — список My Trucks показує його статус
        // замість статусу вантажівки. 0 або 1 елемент.
        trips: {
          where: {
            deletedAt: null,
            status: {
              in: ['ASSIGNED', 'ACCEPTED', 'ON_WAY', 'ON_SITE', 'LOADED'],
            },
          },
          // All open trips; withCurrentTripOnly keeps the one in progress.
          select: {
            id: true,
            status: true,
            atUnloading: true,
            createdAt: true,
            orderNumber: true,
          },
        },
      },
    });
    const withTrip = trucks.map(withCurrentTripOnly);
    // No trip → the manager talks to the driver in direct messages (the
    // truck's chat shows that DM), so those count for the order too.
    const idleDriverToTruck = new Map<string, string>();
    for (const t of withTrip) {
      if (!t.trips?.length && t.currentDriver?.id) {
        idleDriverToTruck.set(t.currentDriver.id, t.id);
      }
    }
    const [lastAt, dmAt] = await Promise.all([
      this.lastMessageAtByTruck(
        userId,
        trucks.map((t) => t.id),
      ),
      this.lastDmAtByPeer(userId, [...idleDriverToTruck.keys()]),
    ]);
    for (const [driverId, at] of dmAt) {
      const truckId = idleDriverToTruck.get(driverId)!;
      const prev = lastAt.get(truckId);
      if (!prev || at > prev) lastAt.set(truckId, at);
    }
    return withTrip.map((t) => ({
      ...t,
      lastMessageAt: lastAt.get(t.id) ?? null,
    }));
  }

  /**
   * Newest direct message / DM file between me and each peer, in one query.
   * Only my own conversations — nobody else's DMs are read.
   */
  private async lastDmAtByPeer(
    userId: string,
    peerIds: string[],
  ): Promise<Map<string, string>> {
    if (peerIds.length === 0) return new Map();
    const ids = Prisma.join(peerIds);
    const rows = await this.prisma.$queryRaw<
      { peerId: string; lastAt: Date | null }[]
    >(Prisma.sql`
      SELECT x."peerId", MAX(x."createdAt") AS "lastAt"
      FROM (
        SELECT CASE WHEN dm."senderId" = ${userId} THEN dm."receiverId"
                    ELSE dm."senderId" END AS "peerId",
               dm."createdAt"
        FROM "DirectMessage" dm
        WHERE dm."deletedAt" IS NULL
          AND ((dm."senderId" = ${userId} AND dm."receiverId" IN (${ids}))
            OR (dm."receiverId" = ${userId} AND dm."senderId" IN (${ids})))
        UNION ALL
        SELECT CASE WHEN dd."uploadedBy" = ${userId} THEN dd."otherUserId"
                    ELSE dd."uploadedBy" END AS "peerId",
               dd."createdAt"
        FROM "DirectMessageDocument" dd
        WHERE dd."deletedAt" IS NULL
          AND ((dd."uploadedBy" = ${userId} AND dd."otherUserId" IN (${ids}))
            OR (dd."otherUserId" = ${userId} AND dd."uploadedBy" IN (${ids})))
      ) x
      GROUP BY x."peerId"
    `);
    const map = new Map<string, string>();
    for (const r of rows) {
      const iso = isoOrUndefined(r.lastAt);
      if (iso) map.set(r.peerId, iso);
    }
    return map;
  }

  /**
   * Latest chat activity per truck for the "My trucks" ordering, in ONE query.
   * Privacy: only what this user may read — messages of chat sessions where they
   * are the manager (live + archived), and files on trips they manage now.
   * System messages and deleted items are ignored; deleted trips still count
   * (the conversation stays). Other managers' chats never leak a timestamp.
   */
  private async lastMessageAtByTruck(
    userId: string,
    truckIds: string[],
  ): Promise<Map<string, string>> {
    if (truckIds.length === 0) return new Map();
    const rows = await this.prisma.$queryRaw<
      { truckId: string; lastMessageAt: Date | null }[]
    >(Prisma.sql`
      SELECT t."truckId", MAX(x."createdAt") AS "lastMessageAt"
      FROM (
        SELECT m."tripId", m."createdAt"
        FROM "Message" m
        JOIN "TripChatSession" s ON s.id = m."sessionId"
        WHERE s."managerId" = ${userId}
          AND m."isSystem" = false
          AND m."deletedAt" IS NULL
        UNION ALL
        SELECT td."tripId", td."createdAt"
        FROM "TripDocument" td
        JOIN "Trip" tm ON tm.id = td."tripId"
        WHERE tm."managerId" = ${userId}
          AND td."deletedAt" IS NULL
      ) x
      JOIN "Trip" t ON t.id = x."tripId"
      WHERE t."truckId" IN (${Prisma.join(truckIds)})
      GROUP BY t."truckId"
    `);
    const map = new Map<string, string>();
    for (const r of rows) {
      if (r.lastMessageAt)
        map.set(r.truckId, new Date(r.lastMessageAt).toISOString());
    }
    return map;
  }

  async findDeactivated(companyId: string) {
    return this.prisma.truck.findMany({
      where: { companyId, isActive: false },
      include: {
        currentDriver: { select: { id: true, firstName: true, lastName: true, avatar: true, status: true, statusUntil: true, lastSeenAt: true, phone: true } },
      },
    });
  }

  async activate(id: string, companyId: string) {
    // Scope to the caller's company — mirrors remove(). Without this guard a
    // teamlead of one company could reactivate another company's truck by id.
    await this.findOne(id, companyId);
    await this.prisma.truck.update({
      where: { id },
      data: { isActive: true },
    });
    return { message: 'Truck activated' };
  }

  async remove(id: string, companyId: string) {
    const truck = await this.findOne(id, companyId);
    await this.prisma.truck.update({
      where: { id },
      data: { isActive: false },
    });
    return { message: `Truck ${truck.plate} deactivated` };
  }

  /*Notes */
  /** A driver reads and writes notes only of the truck they drive now. */
  private async assertDriverTruck(truckId: string, viewer: NoteViewer) {
    if (
      viewer.role === 'DRIVER' &&
      !(await isDriversCurrentTruck(this.prisma, truckId, viewer.id))
    ) {
      throw new NotFoundException('errors.truckNotFound');
    }
  }

  async createNote(
    truckId: string,
    companyId: string,
    userId: string,
    dto: CreateTruckNoteDto,
    role?: string,
  ) {
    await this.assertDriverTruck(truckId, { id: userId, role });
    const truck = await this.findOne(truckId, companyId);
    if (!truck) return;
    return this.prisma.truckNote.create({
      data: {
        truckId,
        userId,
        content: dto.content,
      },
      include: {
        user: { select: { id: true, firstName: true, lastName: true, avatar: true, status: true, statusUntil: true, lastSeenAt: true, role: true } },
      },
    });
  }

  // companyId null = ADMIN (AdminInterceptor); everyone else reads notes of
  // their own company's trucks only.
  async getNotes(
    truckId: string,
    companyId: string | null,
    viewer?: NoteViewer,
  ) {
    if (viewer) await this.assertDriverTruck(truckId, viewer);
    return this.prisma.truckNote.findMany({
      where: { truckId, ...(companyId ? { truck: { companyId } } : {}) },
      include: {
        user: { select: { id: true, firstName: true, lastName: true, avatar: true, status: true, statusUntil: true, lastSeenAt: true, role: true } },
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  async removeNote(
    id: string,
    companyId: string | null,
    viewer?: NoteViewer,
  ) {
    // Anyone in the company can delete a truck note — not only its author.
    // We still scope by company so notes can't be deleted across tenants.
    // ADMIN has companyId nulled by AdminInterceptor, so skip that check.
    // A driver: only notes of the truck they drive now.
    const note = await this.prisma.truckNote.findUnique({
      where: { id },
      include: { truck: { select: { companyId: true, currentDriverId: true } } },
    });
    if (!note) throw new NotFoundException('errors.noteNotFound');
    if (companyId && note.truck.companyId !== companyId) {
      throw new NotFoundException('errors.noteNotFound');
    }
    if (viewer?.role === 'DRIVER' && note.truck.currentDriverId !== viewer.id) {
      throw new NotFoundException('errors.noteNotFound');
    }

    await this.prisma.truckNote.delete({ where: { id } });
    return { message: 'Note deleted' };
  }
}
