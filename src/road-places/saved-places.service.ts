import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import type { SavePlaceDto, UpdatePlaceDto } from './dto/save-place.dto';
import { kmBetween } from './geo';
import { findPosition, parsePosition } from './position';

/** Closer than this to a saved one = the same place. */
const SAME_KM = 0.1;

/** undefined = leave as it is. */
const noteOf = (note?: string | null) =>
  note === undefined ? undefined : note?.trim() || null;

/** The company's own parkings and industrial zones: people confirmed these. */
@Injectable()
export class SavedPlacesService {
  constructor(private prisma: PrismaService) {}

  private async companyOf(userId: string): Promise<string> {
    const me = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { companyId: true },
    });
    if (!me?.companyId) throw new ForbiddenException('errors.forbidden');
    return me.companyId;
  }

  /**
   * Adds a place. Never changes one that is already there: the same spot comes
   * back with `created: false`, a taken name gets the coordinates after it.
   */
  async save(userId: string, dto: SavePlaceDto) {
    const companyId = await this.companyOf(userId);
    const at = await findPosition(dto.position);
    if (!at) throw new BadRequestException('errors.badRequest');

    const kind = dto.kind ?? 'PARKING';
    const saved = await this.prisma.savedParking.findMany({
      where: { companyId },
    });
    const same = saved.find((s) => {
      const p = s.kind === kind && s.coords ? parsePosition(s.coords) : null;
      return p && kmBetween(p, at) < SAME_KM;
    });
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
        parking: await this.prisma.savedParking.create({ data }),
      };
    } catch (e) {
      // Someone took the name meanwhile (a double tap, or a second driver).
      if (
        e instanceof Prisma.PrismaClientKnownRequestError &&
        e.code === 'P2002'
      ) {
        const parking = await this.prisma.savedParking.findUnique({
          where: { companyId_name: { companyId, name } },
        });
        if (parking) return { created: false, parking };
      }
      throw e;
    }
  }

  async update(userId: string, id: string, dto: UpdatePlaceDto) {
    const companyId = await this.companyOf(userId);
    const { count } = await this.prisma.savedParking.updateMany({
      where: { id, companyId },
      data: {
        kind: dto.kind,
        fee: dto.fee,
        guarded: dto.guarded,
        note: noteOf(dto.note),
      },
    });
    if (!count) throw new NotFoundException('errors.notFound');
    return this.prisma.savedParking.findUnique({ where: { id } });
  }
}
