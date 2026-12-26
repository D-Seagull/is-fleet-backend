import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { parsePosition } from '../road-places/position';
import {
  onSameSpot,
  PARKING_FIELDS,
  parkingEditor,
} from '../road-places/shared-parkings';
import { parseAlarmTime } from '../alarms/alarm-time';
import type {
  MarkDayPlanSentDto,
  ParkingOptionDto,
  SaveDayPlanDto,
  SaveParkingDto,
} from './dto/day-plan.dto';

const trimOrNull = (v: string | null | undefined) => {
  const t = v?.trim();
  return t ? t : null;
};

/** The fields of a plan with nothing filled in. */
const EMPTY_PLAN = {
  parkingName: null,
  parkingAddress: null,
  parkingCoords: null,
  parkingGuarded: false,
  pauseHours: null,
  arrivalTime: null,
  arrivalStopId: null,
  ref: null,
  info: null,
  alarmAt: null,
};

/** Parking options with a name, address or coordinates, trimmed. */
const filledParkings = (list: ParkingOptionDto[]) =>
  list
    .map((p) => ({
      name: trimOrNull(p.name),
      address: trimOrNull(p.address),
      coords: trimOrNull(p.coords),
      guarded: p.guarded ?? false,
    }))
    .filter((p) => p.name || p.address || p.coords);

/** Sent, or a draft with something in it — not a bare "Запланована" mark. */
export const HAS_PLAN: Prisma.DayPlanWhereInput = {
  OR: [{ sentAt: { not: null } }, { NOT: EMPTY_PLAN }],
};

/**
 * Day plans ("План на день") and the company's saved parkings.
 *
 * A plan belongs to a truck of the caller's company. ADMIN and TEAMLEAD plan
 * any truck of the company; a MANAGER only the trucks they manage (they still
 * see the others on the board, read-only). The message itself goes out
 * through the normal chat send on the client, so delivery, pushes and
 * translation work exactly like a typed message; the server only records it.
 */
@Injectable()
export class DayPlanService {
  constructor(private prisma: PrismaService) {}

  /** companyId + role from the DB: AdminInterceptor nulls companyId for ADMIN. */
  private async me(userId: string) {
    const me = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { companyId: true, role: true },
    });
    if (!me?.companyId) throw new ForbiddenException('errors.forbidden');
    return { companyId: me.companyId, role: me.role };
  }

  private async truckFor(
    userId: string,
    truckId: string,
    write: boolean,
  ): Promise<{ companyId: string; driverId: string | null }> {
    const me = await this.me(userId);
    const truck = await this.prisma.truck.findFirst({
      where: { id: truckId, companyId: me.companyId },
      select: { managerId: true, currentDriverId: true },
    });
    if (!truck) throw new NotFoundException('errors.truckNotFound');
    if (write && me.role === 'MANAGER' && truck.managerId !== userId) {
      throw new ForbiddenException('errors.forbidden');
    }
    return { companyId: me.companyId, driverId: truck.currentDriverId };
  }

  async get(userId: string, truckId: string, date: string) {
    await this.truckFor(userId, truckId, false);
    return this.prisma.dayPlan.findUnique({
      where: { truckId_date: { truckId, date } },
    });
  }

  async save(userId: string, dto: SaveDayPlanDto) {
    const { companyId } = await this.truckFor(userId, dto.truckId, true);
    // The first filled option always takes the plan's own parking fields, so
    // "has a parking" stays a question about those (HAS_PLAN).
    const [first, ...more] = filledParkings([
      {
        name: dto.parkingName,
        address: dto.parkingAddress,
        coords: dto.parkingCoords,
        guarded: dto.parkingGuarded,
      },
      ...(dto.moreParkings ?? []),
    ]);
    const fields = {
      parkingName: first?.name ?? null,
      parkingAddress: first?.address ?? null,
      parkingCoords: first?.coords ?? null,
      parkingGuarded: first?.guarded ?? false,
      moreParkings: more,
      pauseHours: dto.pauseHours ?? null,
      arrivalTime: dto.arrivalTime ?? null,
      arrivalStopId: dto.arrivalStopId ?? null,
      ref: trimOrNull(dto.ref),
      info: trimOrNull(dto.info),
      alarmAt: dto.alarmAt ? new Date(dto.alarmAt) : null,
    };
    return this.prisma.dayPlan.upsert({
      where: { truckId_date: { truckId: dto.truckId, date: dto.date } },
      create: {
        ...fields,
        companyId,
        truckId: dto.truckId,
        date: dto.date,
        createdById: userId,
      },
      update: { ...fields, updatedById: userId },
    });
  }

  /**
   * Throw away a day's draft. A plan already sent stays (the driver has it).
   * A truck put into "Запланована" by hand that day keeps the mark: its row
   * is only emptied.
   */
  async removeDraft(userId: string, truckId: string, date: string) {
    await this.truckFor(userId, truckId, true);
    const draft = { truckId, date, sentAt: null };
    const [, , left] = await this.prisma.$transaction([
      this.prisma.dayPlan.updateMany({
        where: { ...draft, scheduled: true },
        data: { ...EMPTY_PLAN, moreParkings: [], updatedById: userId },
      }),
      this.prisma.dayPlan.deleteMany({
        where: { ...draft, OR: [{ scheduled: null }, { scheduled: false }] },
      }),
      this.prisma.dayPlan.count({
        where: { truckId, date, sentAt: { not: null } },
      }),
    ]);
    if (left > 0) throw new ConflictException('errors.dayPlanSent');
    return { ok: true };
  }

  async markSent(userId: string, id: string, dto: MarkDayPlanSentDto) {
    const plan = await this.prisma.dayPlan.findUnique({
      where: { id },
      select: { truckId: true, alarmId: true },
    });
    if (!plan) throw new NotFoundException('errors.notFound');
    const { companyId, driverId } = await this.truckFor(
      userId,
      plan.truckId,
      true,
    );

    // The plan's wake-up is replaced, whoever made the previous one (it
    // belongs to the plan, which the caller may edit) — so a new driver or
    // another dispatcher never leaves a second alarm ringing.
    if (plan.alarmId) {
      await this.prisma.alarm.deleteMany({
        where: { id: plan.alarmId, companyId },
      });
    }
    let alarmId: string | null = null;
    if (dto.alarmTime && driverId) {
      const driver = await this.prisma.user.findUnique({
        where: { id: driverId },
        select: { timezone: true },
      });
      const alarm = await this.prisma.alarm.create({
        data: {
          companyId,
          createdById: userId,
          targetUserId: driverId,
          title: dto.alarmTitle?.trim() || 'Plan',
          note: dto.alarmNote?.trim() || null,
          // Wall clock of the driver, like the Alarm tab.
          time: parseAlarmTime(dto.alarmTime, driver?.timezone ?? null),
        },
        select: { id: true },
      });
      alarmId = alarm.id;
    }

    return this.prisma.dayPlan.update({
      where: { id },
      // A sent plan puts the truck in "Запланована" again, even if it was
      // dragged out earlier (scheduled back to "follow the plan").
      data: { sentAt: new Date(), sentById: userId, alarmId, scheduled: null },
    });
  }

  /**
   * Put a truck in the board's "Запланована" column by hand, or take it out.
   * In: today's plan is marked (made empty if there is none). Out: every
   * plan from today on is marked out, so a sent one stops holding it there.
   */
  async setScheduled(
    userId: string,
    truckId: string,
    today: string,
    scheduled: boolean,
  ) {
    const { companyId } = await this.truckFor(userId, truckId, true);
    if (scheduled) {
      await this.prisma.dayPlan.upsert({
        where: { truckId_date: { truckId, date: today } },
        create: {
          companyId,
          truckId,
          date: today,
          scheduled: true,
          createdById: userId,
        },
        update: { scheduled: true, updatedById: userId },
      });
    } else {
      await this.prisma.dayPlan.updateMany({
        where: { truckId, date: { gte: today } },
        data: { scheduled: false, updatedById: userId },
      });
    }
    return { ok: true, scheduled };
  }

  /** The confirmed parkings of all companies. */
  async parkings(userId: string) {
    const me = await parkingEditor(this.prisma, userId);
    const all = await this.prisma.savedParking.findMany({
      select: { ...PARKING_FIELDS, companyId: true },
      orderBy: { name: 'asc' },
    });
    return all.map(({ companyId, ...p }) => ({
      ...p,
      canDelete: me.isAdmin || (!!companyId && companyId === me.companyId),
    }));
  }

  async saveParking(userId: string, dto: SaveParkingDto) {
    const { companyId } = await this.me(userId);
    const name = dto.name.trim();
    if (!name) throw new ConflictException('errors.nameRequired');
    const fields = {
      address: trimOrNull(dto.address),
      coords: trimOrNull(dto.coords),
      guarded: dto.guarded ?? false,
    };
    const at = fields.coords ? parsePosition(fields.coords) : null;
    if (at) {
      // Another company has this very place: one sign on the map is enough.
      const others = await this.prisma.savedParking.findMany({
        where: { OR: [{ companyId: null }, { companyId: { not: companyId } }] },
        select: PARKING_FIELDS,
      });
      const same = onSameSpot(others, 'PARKING', at);
      if (same) return same;
    }
    try {
      // Same name again = update that parking (the list is by name).
      return await this.prisma.savedParking.upsert({
        where: { companyId_name: { companyId, name } },
        create: { ...fields, companyId, name, createdById: userId },
        update: fields,
        select: PARKING_FIELDS,
      });
    } catch (e) {
      if (
        e instanceof Prisma.PrismaClientKnownRequestError &&
        e.code === 'P2002'
      ) {
        throw new ConflictException('errors.duplicate');
      }
      throw e;
    }
  }

  /** Gone for every company, so only for the one that added it, or an admin. */
  async removeParking(userId: string, id: string) {
    const { companyId, isAdmin } = await parkingEditor(this.prisma, userId);
    const { count } = await this.prisma.savedParking.deleteMany({
      where: isAdmin ? { id } : { id, companyId },
    });
    if (count === 0) throw new NotFoundException('errors.notFound');
    return { ok: true };
  }
}
