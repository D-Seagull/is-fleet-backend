import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import type { SavePlaceDto, UpdatePlaceDto } from './dto/save-place.dto';
import { findPosition } from './position';
import { onSameSpot, PARKING_FIELDS, parkingEditor } from './shared-parkings';

/** undefined = leave as it is. */
const noteOf = (note?: string | null) =>
  note === undefined ? undefined : note?.trim() || null;

/** Parkings and industrial zones people confirmed: one list for all companies. */
@Injectable()
export class SavedPlacesService {
  constructor(private prisma: PrismaService) {}

  /**
   * Adds a place. Never changes one that is already there: the same spot comes
   * back with `created: false`, a taken name gets the coordinates after it.
   */
  async save(userId: string, dto: SavePlaceDto) {
    const { companyId } = await parkingEditor(this.prisma, userId);
    const at = await findPosition(dto.position);
    if (!at) throw new BadRequestException('errors.badRequest');

    const kind = dto.kind ?? 'PARKING';
    const saved = await this.prisma.savedParking.findMany({
      select: PARKING_FIELDS,
    });
    const same = onSameSpot(saved, kind, at);
    if (same) return { created: false, parking: same };

    const where = `${at[0].toFixed(3)}, ${at[1].toFixed(3)}`;
    const typed = dto.name?.trim();
    const names = new Set(saved.map((s) => s.name));
    const name =
      typed && !names.has(typed)
        ? typed
        : `${(typed || 'P').slice(0, 90)} (${where})`;
    const data = {
      companyId,
      createdById: userId,
      name,
      coords: `${at[0].toFixed(5)}, ${at[1].toFixed(5)}`,
      kind,
      fee: dto.fee ?? null,
      guarded: dto.guarded ?? false,
      note: noteOf(dto.note),
    };
    try {
      return {
        created: true,
        parking: await this.prisma.savedParking.create({
          data,
          select: PARKING_FIELDS,
        }),
      };
    } catch (e) {
      // Someone took the name meanwhile (a double tap, or a second driver).
      if (
        e instanceof Prisma.PrismaClientKnownRequestError &&
        e.code === 'P2002'
      ) {
        const parking = await this.prisma.savedParking.findFirst({
          where: { companyId, name },
          select: PARKING_FIELDS,
        });
        if (parking) return { created: false, parking };
      }
      throw e;
    }
  }

  /** Any company may correct what is known about a place. */
  async update(userId: string, id: string, dto: UpdatePlaceDto) {
    await parkingEditor(this.prisma, userId);
    const { count } = await this.prisma.savedParking.updateMany({
      where: { id },
      data: {
        kind: dto.kind,
        fee: dto.fee,
        guarded: dto.guarded,
        note: noteOf(dto.note),
      },
    });
    if (!count) throw new NotFoundException('errors.notFound');
    return this.prisma.savedParking.findUnique({
      where: { id },
      select: PARKING_FIELDS,
    });
  }
}
