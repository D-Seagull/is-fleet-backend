import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../prisma/prisma.service';

/**
 * What HERE counts apart, each with its own free allowance a month: 30 000
 * pictures, as many of traffic, 5 000 routes, 30 000 searches. The defaults are low on purpose:
 * every server together shares one allowance. `batch` = taken from the
 * database at once, so that a picture doesn't cost a query.
 */
const KINDS = {
  here: { env: 'HERE_MONTHLY_LIMIT', limit: 5_000, batch: 50 },
  'here-traffic': { env: 'HERE_TRAFFIC_LIMIT', limit: 5_000, batch: 10 },
  'here-route': { env: 'HERE_ROUTE_LIMIT', limit: 800, batch: 5 },
  'here-search': { env: 'HERE_SEARCH_LIMIT', limit: 5_000, batch: 5 },
} as const;
export type HereKind = keyof typeof KINDS;

/** After a "no" the database is left alone for a while. */
const PAUSE_MS = 60_000;

interface Share {
  left: number;
  month: string;
  closedUntil: number;
  refill: Promise<void> | null;
}

/**
 * Our own stop for the paid HERE requests: HERE has no spending limit. Counts
 * in the database, so a restart or a second server doesn't start from zero.
 * Whatever goes wrong here means "no": a bill is worse than a plainer map.
 */
@Injectable()
export class HereQuotaService {
  private readonly logger = new Logger(HereQuotaService.name);
  private readonly shares = new Map<HereKind, Share>();

  constructor(
    private config: ConfigService,
    private prisma: PrismaService,
  ) {}

  /** Books one request; false = this month's share is used up. */
  async take(kind: HereKind): Promise<boolean> {
    for (;;) {
      const month = new Date().toISOString().slice(0, 7);
      let share = this.shares.get(kind);
      if (share?.month !== month) {
        share = { left: 0, month, closedUntil: 0, refill: null };
        this.shares.set(kind, share);
      }
      if (share.left > 0) {
        share.left--;
        return true;
      }
      if (Date.now() < share.closedUntil) return false;
      const waiting = share;
      waiting.refill ??= this.book(kind, waiting).finally(
        () => (waiting.refill = null),
      );
      await waiting.refill;
    }
  }

  private async book(kind: HereKind, share: Share) {
    const { env, limit: usual, batch } = KINDS[kind];
    const raw = this.config.get<string>(env)?.trim();
    const limit = raw ? Number(raw) : usual;
    try {
      // The check and the count are one statement: two servers can't both
      // take the last requests.
      const booked =
        limit >= batch
          ? await this.prisma.$executeRaw`
              INSERT INTO "MonthlyUsage" ("service", "month", "used")
              VALUES (${kind}, ${share.month}, ${batch})
              ON CONFLICT ("service", "month") DO UPDATE
              SET "used" = "MonthlyUsage"."used" + ${batch}
              WHERE "MonthlyUsage"."used" + ${batch} <= ${limit}`
          : 0;
      if (booked) {
        share.left = batch;
        return;
      }
      this.logger.warn(`${kind}: this month's ${raw ?? limit} are used`);
    } catch (e) {
      this.logger.error(
        `${kind}: requests not counted, off: ${e instanceof Error ? e.name : 'error'}`,
      );
    }
    share.closedUntil = Date.now() + PAUSE_MS;
  }
}
