import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import type { LatLng } from './geo';
import type {
  SavePositionNoteDto,
  SaveRouteNoteDto,
  SaveVehicleNoteDto,
} from './dto/map-notes.dto';

type Kind = 'ROUTE' | 'VEHICLE' | 'POSITION';

/** After this a truck is surely somewhere else. */
const POSITION_MS = 12 * 3_600_000;

/** `at: null` = taken off by hand: what the driver sent before that is not shown. */
type PositionNote = { at: LatLng | null; time: number; next: string | null };

/**
 * What a dispatcher set by hand on the planner's map. Kept per user: the notes
 * are only ever read and written by their author, so the ids in them need no
 * check against the company.
 */
@Injectable()
export class MapNotesService {
  constructor(private prisma: PrismaService) {}

  async get(userId: string, truck: string, trip: string) {
    const [rows, driver] = await Promise.all([
      this.prisma.mapNote.findMany({
        where: {
          userId,
          OR: [
            { kind: 'ROUTE', of: trip },
            { kind: { in: ['VEHICLE', 'POSITION'] }, of: truck },
          ],
        },
        select: { kind: true, value: true },
      }),
      this.driverPosition(userId, truck),
    ]);
    const value = (kind: Kind) =>
      rows.find((r) => r.kind === kind)?.value ?? null;
    const note = value('POSITION') as PositionNote | null;
    // The newer of the two: set by hand or sent by the driver's phone.
    const position =
      driver && driver.time > (note?.time ?? 0)
        ? // The chosen stop stays chosen while the truck goes on.
          { ...driver, next: note?.next ?? null }
        : note;
    return {
      route: value('ROUTE'),
      vehicle: value('VEHICLE'),
      position:
        position?.at && Date.now() - position.time < POSITION_MS
          ? position
          : null,
    };
  }

  /** Last sent by the phone of the truck's driver; only for the same company. */
  private async driverPosition(
    userId: string,
    truckId: string,
  ): Promise<PositionNote | null> {
    if (truckId === 'free') return null;
    // companyId from the DB: AdminInterceptor nulls it on the request for ADMIN.
    const me = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { companyId: true },
    });
    if (!me?.companyId) return null;
    const truck = await this.prisma.truck.findFirst({
      where: { id: truckId, companyId: me.companyId },
      select: { currentDriver: { select: { position: true } } },
    });
    const p = truck?.currentDriver?.position;
    if (p?.lat == null || p.lng == null || !p.takenAt) return null;
    return { at: [p.lat, p.lng], time: p.takenAt.getTime(), next: null };
  }

  saveRoute(
    userId: string,
    { trip, vias, order, placed }: SaveRouteNoteDto,
  ): Promise<{ ok: true }> {
    const empty =
      !vias.length && !order?.length && !Object.keys(placed ?? {}).length;
    return this.set(
      userId,
      'ROUTE',
      trip,
      empty
        ? null
        : {
            vias: vias.map(({ id, at, after, label }) => ({
              id,
              at,
              after,
              ...(label && { label }),
            })),
            ...(order?.length && { order }),
            ...(placed && { placed }),
          },
    );
  }

  saveVehicle(userId: string, { truck, ...v }: SaveVehicleNoteDto) {
    return this.set(userId, 'VEHICLE', truck, {
      height: v.height,
      length: v.length,
      weight: v.weight,
      avoidFerries: v.avoidFerries,
    });
  }

  savePosition(
    userId: string,
    { truck, at, time, next }: SavePositionNoteDto,
  ): Promise<{ ok: true }> {
    // A clock that runs ahead must not keep the position longer.
    const entered = Math.min(time ?? Date.now(), Date.now());
    return this.set(userId, 'POSITION', truck, {
      at: at ?? null,
      time: entered,
      next: next ?? null,
    });
  }

  private async set(
    userId: string,
    kind: Kind,
    of: string,
    value: Prisma.InputJsonObject | null,
  ): Promise<{ ok: true }> {
    if (!value) {
      await this.prisma.mapNote.deleteMany({ where: { userId, kind, of } });
    } else {
      await this.prisma.mapNote.upsert({
        where: { userId_kind_of: { userId, kind, of } },
        create: { userId, kind, of, value },
        update: { value },
      });
    }
    return { ok: true };
  }
}
