import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

/** The closest TomTom has. */
const MAX_ZOOM = 19;

/** Satellite tiles for the parking map, through us so the key stays here. */
@Injectable()
export class SatelliteService {
  private readonly logger = new Logger(SatelliteService.name);

  constructor(private config: ConfigService) {}

  async tile(z: number, x: number, y: number) {
    const key = this.config.get<string>('TOMTOM_API_KEY');
    const side = 2 ** z;
    if (
      !key ||
      z < 0 ||
      z > MAX_ZOOM ||
      x < 0 ||
      y < 0 ||
      x >= side ||
      y >= side
    )
      throw new NotFoundException('errors.notFound');
    let status: number | string = 'no answer';
    try {
      const res = await fetch(
        `https://api.tomtom.com/map/1/tile/sat/main/${z}/${x}/${y}.jpg?key=${key}`,
        { signal: AbortSignal.timeout(10_000) },
      );
      if (res.ok) {
        return {
          image: Buffer.from(await res.arrayBuffer()),
          cache: res.headers.get('cache-control') ?? 'private, max-age=86400',
        };
      }
      status = res.status;
    } catch {
      // Reported below, without the address: it carries the key.
    }
    this.logger.warn(`TomTom satellite tile: ${status}`);
    throw new NotFoundException('errors.notFound');
  }
}
