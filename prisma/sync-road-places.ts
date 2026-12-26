/**
 * Fill or refresh the RoadPlace table from OpenStreetMap by hand:
 *   npm run sync:road-places             all countries
 *   npm run sync:road-places -- LT CZ    only these
 *   npm run sync:road-places -- PL PARKING   only this kind
 */
import { PrismaClient } from '@prisma/client';
import { RoadPlacesSyncService } from '../src/road-places/road-places-sync.service';
import { ROAD_PLACE_KINDS } from '../src/road-places/osm';
import type { PrismaService } from '../src/prisma/prisma.service';

async function main() {
  const prisma = new PrismaClient();
  try {
    const args = process.argv.slice(2);
    const kinds = ROAD_PLACE_KINDS.filter((k) => args.includes(k));
    const only = args.filter((a) => a.length === 2);
    const sync = new RoadPlacesSyncService(prisma as unknown as PrismaService);
    const failed = await sync.syncAll(
      only.length ? only : undefined,
      kinds.length ? kinds : undefined,
    );
    console.log(
      await prisma.roadPlace.groupBy({
        by: ['country', 'kind'],
        _count: true,
        orderBy: [{ country: 'asc' }, { kind: 'asc' }],
      }),
    );
    if (failed.length) {
      console.error('Not refreshed:', failed.join(', '));
      process.exitCode = 1;
    }
  } finally {
    await prisma.$disconnect();
  }
}

void main();
