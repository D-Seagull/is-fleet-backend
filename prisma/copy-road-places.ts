/**
 * Copy the parkings from this machine's database (DATABASE_URL in .env) into
 * another one, e.g. production:
 *   npm run copy:road-places                              what would be copied
 *   npm run copy:road-places -- --write                   copy: the shared places and
 *                                                         the confirmed parkings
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

    // --- The confirmed ones, for all companies too -------------------------
    const [column] = await to.$queryRaw<{ is_nullable: string }[]>`
      SELECT is_nullable FROM information_schema.columns
      WHERE table_schema = current_schema()
        AND table_name = 'SavedParking' AND column_name = 'companyId'`;
    if (column?.is_nullable !== 'YES')
      throw new Error(
        'The confirmed parkings need the newer backend there: deploy it, then run this again.',
      );
    const saved = await from.savedParking.findMany();
    const key = (p: { kind: string; name: string; coords: string | null }) =>
      [p.kind, p.name, p.coords].join('|');
    const taken = new Set((await to.savedParking.findMany()).map(key));
    const newOnes = saved.filter((p) => !taken.has(key(p)));
    console.log(
      `Confirmed parkings: ${saved.length} here, ${taken.size} there, ${newOnes.length} to add.`,
    );
    if (write && newOnes.length) {
      const { count } = await to.savedParking.createMany({
        // Nobody's there, so only an admin can delete them.
        data: newOnes.map(({ id: _id, ...p }) => ({
          ...p,
          companyId: null,
          createdById: 'import',
        })),
      });
      console.log(`  added ${count}`);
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
