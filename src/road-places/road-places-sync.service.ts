import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { PrismaService } from '../prisma/prisma.service';
import {
  mergePieces,
  overpassQuery,
  ROAD_PLACE_KINDS,
  toRow,
  type OsmElement,
  type RoadPlaceKind,
  type RoadPlaceRow,
} from './osm';

/** Europe without Russia, Belarus and Serbia (not needed); the main ones first. */
export const ROAD_PLACE_COUNTRIES = (
  'PL DE CZ NL BE AT LT FR GB IE LU CH IT ES PT DK SE NO FI EE LV ' +
  'SK HU SI HR RO BG GR BA ME MK AL UA MD'
).split(' ');

const DEFAULT_OVERPASS_URLS =
  'https://overpass-api.de/api/interpreter,https://overpass.private.coffee/api/interpreter';

const ATTEMPTS = 4;
/** A result this much smaller than what we have is a broken answer, not news. */
const MIN_SHARE_OF_OLD = 0.5;
const CHUNK = 2000;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Refreshes our copy of the OSM places once a week. The public Overpass
 * servers are often busy, so nothing is asked live: each country and kind is
 * fetched on its own, and when that fails the old rows simply stay.
 */
@Injectable()
export class RoadPlacesSyncService {
  private readonly logger = new Logger(RoadPlacesSyncService.name);
  private running = false;

  constructor(private prisma: PrismaService) {}

  @Cron('40 2 * * 0')
  async weekly() {
    if (process.env.ROAD_PLACES_SYNC_ENABLED !== 'true') return;
    await this.syncAll();
  }

  /** Returns the pairs that failed, e.g. ["DE INDUSTRIAL"]. */
  async syncAll(
    countries: string[] = ROAD_PLACE_COUNTRIES,
    kinds: readonly RoadPlaceKind[] = ROAD_PLACE_KINDS,
    pauseMs = 15_000,
  ): Promise<string[]> {
    if (this.running) return [];
    this.running = true;
    const failed: string[] = [];
    try {
      for (const country of countries) {
        for (const kind of kinds) {
          try {
            const n = await this.syncOne(country, kind, pauseMs);
            this.logger.log(`${country} ${kind}: ${n} places`);
          } catch (e) {
            failed.push(`${country} ${kind}`);
            this.logger.warn(
              `${country} ${kind} not refreshed, old rows kept: ${(e as Error).message}`,
            );
          }
          await sleep(pauseMs);
        }
      }
    } finally {
      this.running = false;
    }
    return failed;
  }

  async syncOne(
    country: string,
    kind: RoadPlaceKind,
    pauseMs = 15_000,
  ): Promise<number> {
    const elements = await this.fetchElements(
      overpassQuery(country, kind),
      pauseMs,
    );
    const rows = mergePieces(
      elements
        .map((el) => toRow(el, country, kind))
        .filter((r): r is RoadPlaceRow => r !== null),
    );
    const where = { source: 'OSM', country, kind };
    const old = await this.prisma.roadPlace.count({ where });
    // Nothing before and nothing now is fine: a small country may have none.
    if (rows.length < old * MIN_SHARE_OF_OLD) {
      throw new Error(`only ${rows.length} places, had ${old}`);
    }
    await this.prisma.$transaction(
      async (tx) => {
        await tx.roadPlace.deleteMany({ where });
        for (let i = 0; i < rows.length; i += CHUNK) {
          // A place on a border can come with both countries: first one wins.
          await tx.roadPlace.createMany({
            data: rows.slice(i, i + CHUNK),
            skipDuplicates: true,
          });
        }
      },
      { timeout: 120_000, maxWait: 20_000 },
    );
    return rows.length;
  }

  private async fetchElements(
    query: string,
    pauseMs: number,
  ): Promise<OsmElement[]> {
    const urls = (process.env.OVERPASS_URLS || DEFAULT_OVERPASS_URLS)
      .split(',')
      .map((u) => u.trim())
      .filter(Boolean);
    let last = 'no server';
    for (let i = 0; i < ATTEMPTS; i++) {
      if (i) await sleep(pauseMs * i * 2);
      try {
        const res = await fetch(urls[i % urls.length], {
          method: 'POST',
          headers: { 'User-Agent': 'road-places-sync/1.0' },
          body: new URLSearchParams({ data: query }),
          signal: AbortSignal.timeout(300_000),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const json = (await res.json()) as {
          elements?: OsmElement[];
          remark?: string;
        };
        // A timeout inside Overpass is a 200 with part of the data.
        if (json.remark) throw new Error(json.remark);
        return json.elements ?? [];
      } catch (e) {
        last = (e as Error).message;
      }
    }
    throw new Error(last);
  }
}
