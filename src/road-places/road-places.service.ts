import { BadRequestException, Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import type { AlongRouteDto } from './dto/along-route.dto';
import { corridorBoxes, densify, kmBetween, locateOnLine } from './geo';

/** Longer than any trip in Europe; keeps one request from scanning it all. */
const MAX_LINE_KM = 6000;
const MAX_PLACES = 2000;

const round1 = (n: number) => Math.round(n * 10) / 10;

@Injectable()
export class RoadPlacesService {
  constructor(private prisma: PrismaService) {}

  /**
   * Places within `km` of the line, in the order they come on the way. With
   * too many, the ones closest to the line are kept (`truncated`).
   */
  async along(dto: AlongRouteDto) {
    let total = 0;
    for (let i = 1; i < dto.line.length; i++) {
      total += kmBetween(dto.line[i - 1], dto.line[i]);
    }
    if (total > MAX_LINE_KM) throw new BadRequestException('errors.badRequest');

    const line = densify(dto.line);
    const rows = await this.prisma.roadPlace.findMany({
      where: {
        ...(dto.kinds?.length ? { kind: { in: dto.kinds } } : {}),
        OR: corridorBoxes(line, dto.km).map((b) => ({
          lat: { gte: b.minLat, lte: b.maxLat },
          lng: { gte: b.minLng, lte: b.maxLng },
        })),
      },
      select: {
        id: true,
        source: true,
        kind: true,
        country: true,
        lat: true,
        lng: true,
        name: true,
        capacity: true,
        fee: true,
        guarded: true,
        amenities: true,
        openingHours: true,
      },
    });
    const near = rows
      .map((r) => ({ r, ...locateOnLine([r.lat, r.lng], line) }))
      .filter((x) => x.offKm <= dto.km)
      .sort((a, b) => a.offKm - b.offKm);
    return {
      truncated: near.length > MAX_PLACES,
      places: near
        .slice(0, MAX_PLACES)
        .sort((a, b) => a.atKm - b.atKm)
        .map(({ r, offKm, atKm }) => ({
          ...r,
          offKm: round1(offKm),
          atKm: Math.round(atKm),
        })),
    };
  }
}
