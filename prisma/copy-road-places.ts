/**
 * Copy the parkings from this machine's database (DATABASE_URL in .env) into
 * another one, e.g. production:
 *   npm run copy:road-places                              what would be copied
 *   npm run copy:road-places -- --write                   the shared places
 *   npm run copy:road-places -- --write "Company name"    and that company's own
 *
 * It asks for the other database's address and keeps it nowhere. Only adds:
 * what is already there is never changed or deleted.
 */
import { PrismaClient } from '@prisma/client';
import { createInterface } from 'node:readline';
import { Writable } from 'node:stream';

const CHUNK = 2000;

/** Typed or pasted without showing it: the address holds the password. */
function askHidden(question: string): Promise<string> {
  process.stdout.write(question);
  const silent = new Writable({ write: (_chunk, _enc, done) => done() });
  const rl = createInterface({
    input: process.stdin,
    output: silent,
    terminal: process.stdin.isTTY,
  });
  return new Promise((resolve) =>
    rl.question('', (answer) => {
      rl.close();
      process.stdout.write('\n');
      resolve(answer.trim().replace(/^["']|["']$/g, ''));
    }),
  );
}

/** Which database an address leads to, whatever the port or password. */
const whereTo = (address: string): string => {
  const u = new URL(address);
  return [
    u.hostname,
    u.username,
    u.pathname,
    u.searchParams.get('schema') ?? 'public',
  ].join(' ');
};

function connect(address: string): PrismaClient {
  const u = new URL(address);
  // Supabase's pool; without this Prisma fails on its second query.
  if (u.port === '6543') u.searchParams.set('pgbouncer', 'true');
  return new PrismaClient({ datasourceUrl: u.toString() });
}

async function main() {
  const args = process.argv.slice(2);
  const write = args.includes('--write');
  const companyName = args.find((a) => !a.startsWith('--'));

  const from = new PrismaClient();
  const target = await askHidden(
    'Address of the database to copy INTO (it is not shown): ',
  );
  let to: PrismaClient | undefined;
  try {
    if (!/^postgres(ql)?:\/\//.test(target))
      throw new Error('That is not a postgresql:// address.');
    if (whereTo(target) === whereTo(process.env.DATABASE_URL ?? ''))
      throw new Error('That is the same database the parkings come from.');
    to = connect(target);

    // --- The places all companies share -----------------------------------
    const places = await from.roadPlace.findMany();
    const there = new Set(
      (await to.roadPlace.findMany({ select: { id: true } })).map((p) => p.id),
    );
    const fresh = places.filter((p) => !there.has(p.id));
    console.log(
      `Shared places: ${places.length} here, ${there.size} there, ${fresh.length} to add.`,
    );
    if (write) {
      for (let i = 0; i < fresh.length; i += CHUNK) {
        await to.roadPlace.createMany({
          data: fresh.slice(i, i + CHUNK),
          skipDuplicates: true,
        });
        console.log(`  ${Math.min(i + CHUNK, fresh.length)} / ${fresh.length}`);
      }
    }

    // --- One company's confirmed parkings ----------------------------------
    const lists = await from.company.findMany({
      where: { savedParkings: { some: {} } },
      select: { name: true, _count: { select: { savedParkings: true } } },
    });
    if (!companyName) {
      console.log('Companies here with confirmed parkings (not copied now):');
      for (const c of lists)
        console.log(`  "${c.name}": ${c._count.savedParkings}`);
    } else {
      const only = async (db: PrismaClient, side: string) => {
        const found = await db.company.findMany({
          where: { name: { equals: companyName, mode: 'insensitive' } },
          select: { id: true },
        });
        if (found.length !== 1)
          throw new Error(
            `${found.length} companies named "${companyName}" ${side}, need exactly one.`,
          );
        return found[0].id;
      };
      const [fromId, toId] = [
        await only(from, 'here'),
        await only(to, 'there'),
      ];
      const saved = await from.savedParking.findMany({
        where: { companyId: fromId },
      });
      const taken = new Set(
        (
          await to.savedParking.findMany({
            where: { companyId: toId },
            select: { name: true },
          })
        ).map((p) => p.name),
      );
      const newOnes = saved.filter((p) => !taken.has(p.name));
      console.log(
        `Confirmed parkings of "${companyName}": ${saved.length} here, ${newOnes.length} to add.`,
      );
      if (write && newOnes.length) {
        // The people here have other ids there.
        const author = await to.user.findFirst({
          where: { companyId: toId },
          orderBy: { createdAt: 'asc' },
          select: { id: true },
        });
        if (!author) throw new Error('That company has no people there yet.');
        const { count } = await to.savedParking.createMany({
          data: newOnes.map(({ id: _id, ...p }) => ({
            ...p,
            companyId: toId,
            createdById: author.id,
          })),
          skipDuplicates: true,
        });
        console.log(`  added ${count}`);
      }
    }

    console.log(
      write
        ? `Done. There now: ${await to.roadPlace.count()} shared places.`
        : 'Nothing was written. Add --write to copy.',
    );
  } finally {
    await from.$disconnect();
    await to?.$disconnect();
  }
}

main().catch((e: unknown) => {
  // Prisma puts the server's name into its errors, never the password.
  console.error(e instanceof Error ? e.message : e);
  process.exitCode = 1;
});
