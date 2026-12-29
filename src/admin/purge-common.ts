import { Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { SupabaseStorageService } from 'src/supabase-storage/supabase-storage.service';

/** Shared bits of the irreversible admin deletes (company, user). */

export type PurgeCounts = Record<string, number>;

/** Thrown inside a preview's transaction to roll the dry run back. */
export class DryRunRollback extends Error {
  constructor(
    readonly counts: PurgeCounts,
    readonly files: number,
  ) {
    super('dry-run rollback');
  }
}

// Dozens of statements in one transaction — same budget as the road-places
// sync.
export const PURGE_TX_OPTS = { timeout: 120_000, maxWait: 20_000 };
const FILE_BATCH = 100;

/** Collects storage paths, skipping empties. */
export function fileBag() {
  const files: string[] = [];
  const keep = (...paths: Array<string | null | undefined>) => {
    for (const p of paths) if (p) files.push(p);
  };
  return { files, keep };
}

export function uniqueFiles(paths: string[]): number {
  return new Set(paths).size;
}

/**
 * Best-effort removal after the commit; returns how many paths stayed.
 * Old rows may carry a full URL instead of a storage key — those are skipped.
 */
export async function removeFiles(
  storage: SupabaseStorageService,
  logger: Logger,
  paths: string[],
): Promise<number> {
  const unique = [...new Set(paths)].filter((p) => !/^https?:\/\//i.test(p));
  let failed = 0;
  for (let i = 0; i < unique.length; i += FILE_BATCH) {
    const [first, ...rest] = unique.slice(i, i + FILE_BATCH);
    try {
      await storage.deleteFile(first, ...rest);
    } catch (e) {
      failed += 1 + rest.length;
      logger.warn(
        `purge: ${1 + rest.length} files kept in storage: ${(e as Error).message}`,
      );
    }
  }
  return failed;
}

export function describeError(e: unknown): string {
  if (e instanceof Prisma.PrismaClientKnownRequestError) {
    return `${e.code} ${JSON.stringify(e.meta ?? {})}`;
  }
  return e instanceof Error ? e.message : String(e);
}
