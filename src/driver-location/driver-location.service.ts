import { Injectable, NotFoundException } from '@nestjs/common';
import type { DriverPosition } from '@prisma/client';
import { t } from '../i18n/i18n';
import { PrismaService } from '../prisma/prisma.service';
import { PushService } from '../push/push.service';
import type {
  Allowed,
  AskWay,
  SendPositionDto,
} from './dto/driver-location.dto';

/** Several dispatchers, or an impatient one: the phone is not asked again so soon. */
const AGAIN_MS: Record<AskWay, number> = { AUTO: 20_000, DRIVER: 60_000 };

/**
 * Where a driver is: only on request or with a new trip status, never
 * followed. Only the last position is kept.
 */
@Injectable()
export class DriverLocationService {
  /** driver + way → when they were asked last. */
  private readonly asked = new Map<string, number>();

  constructor(
    private prisma: PrismaService,
    private push: PushService,
  ) {}

  /** The last known position of the truck's driver, for the dispatcher. */
  async ofTruck(userId: string, truckId: string) {
    const driver = await this.driverOf(userId, truckId);
    if (!driver) {
      return { driver: null, allowed: null, away: false, position: null };
    }
    const row = await this.prisma.driverPosition.findUnique({
      where: { driverId: driver.id },
    });
    return {
      driver: { id: driver.id, name: nameOf(driver) },
      /** null = their app can't send it: an older one. */
      allowed: (row?.allowed ?? null) as Allowed | null,
      away: isAway(driver),
      position: positionOf(row),
    };
  }

  /** Ask the phone or the driver; `asked: false` = no use or not allowed to. */
  async ask(userId: string, truckId: string, way: AskWay) {
    const state = await this.ofTruck(userId, truckId);
    const { driver, allowed, away } = state;
    if (!driver || !allowed || away) return { ...state, asked: false };
    if (way === 'AUTO' && allowed === 'DENIED') {
      return { ...state, asked: false };
    }

    const key = `${driver.id}:${way}`;
    const now = Date.now();
    if (now - (this.asked.get(key) ?? 0) >= AGAIN_MS[way]) {
      this.asked.set(key, now);
      await this.prisma.driverPosition.update({
        where: { driverId: driver.id },
        data: { askedAt: new Date(now), askedById: userId },
      });
      if (way === 'AUTO') {
        await this.push.signal(driver.id, 'position_request', {
          type: 'POSITION_REQUEST',
        });
      } else {
        await this.push.sendLocalizedToUsers(
          [driver.id],
          (lang) => ({
            title: t(lang, 'driverLocation.askTitle'),
            body: t(lang, 'driverLocation.askBody'),
          }),
          { data: { type: 'POSITION_ASK' }, whenActive: 'push' },
        );
      }
    }
    return { ...state, asked: true };
  }

  /** From the driver's phone. */
  async save(
    driverId: string,
    { at, accuracy, time, source }: SendPositionDto,
  ): Promise<{ ok: true }> {
    // A clock that runs ahead must not keep the position fresh for longer.
    const takenAt = new Date(Math.min(time, Date.now()));
    const [lat, lng] = at;
    const data = { lat, lng, accuracy: accuracy ?? null, takenAt, source };
    await this.prisma.driverPosition.createMany({
      data: { driverId },
      skipDuplicates: true,
    });
    // Sent late from a dead zone: a newer one stays.
    await this.prisma.driverPosition.updateMany({
      where: {
        driverId,
        OR: [{ takenAt: null }, { takenAt: { lte: takenAt } }],
      },
      data,
    });
    return { ok: true };
  }

  async setAllowed(driverId: string, allowed: Allowed): Promise<{ ok: true }> {
    await this.prisma.driverPosition.upsert({
      where: { driverId },
      create: { driverId, allowed },
      update: { allowed },
    });
    return { ok: true };
  }

  /** For the driver: what is kept about them and who asked last. */
  async mine(driverId: string) {
    const row = await this.prisma.driverPosition.findUnique({
      where: { driverId },
    });
    const by = row?.askedById
      ? await this.prisma.user.findUnique({
          where: { id: row.askedById },
          select: { firstName: true, lastName: true },
        })
      : null;
    return {
      position: positionOf(row),
      asked: row?.askedAt
        ? { time: row.askedAt.getTime(), by: by && nameOf(by) }
        : null,
    };
  }

  private async driverOf(userId: string, truckId: string) {
    // companyId from the DB: AdminInterceptor nulls it on the request for ADMIN.
    const me = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { companyId: true },
    });
    const truck =
      me?.companyId &&
      (await this.prisma.truck.findFirst({
        where: { id: truckId, companyId: me.companyId },
        select: {
          currentDriver: {
            select: {
              id: true,
              firstName: true,
              lastName: true,
              status: true,
              statusUntil: true,
            },
          },
        },
      }));
    if (!truck) throw new NotFoundException('errors.truckNotFound');
    return truck.currentDriver;
  }
}

/** On holiday nobody asks where they are. */
function isAway(d: { status: string; statusUntil: Date | null }) {
  return (
    d.status === 'VACATION' &&
    (!d.statusUntil || d.statusUntil.getTime() > Date.now())
  );
}

function positionOf(row: DriverPosition | null) {
  if (row?.lat == null || row.lng == null || !row.takenAt) return null;
  return {
    at: [row.lat, row.lng] as [number, number],
    time: row.takenAt.getTime(),
    accuracy: row.accuracy,
    source: row.source,
  };
}

const nameOf = (u: { firstName: string; lastName: string | null }) =>
  [u.firstName, u.lastName].filter(Boolean).join(' ');
