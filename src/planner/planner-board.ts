/**
 * Pure rules of the dispatcher board (planner), kept apart from Prisma so
 * they are unit-tested on their own.
 *
 * A truck sits in ONE column, decided by its current trip (the one
 * `sortByProgress` puts first):
 *   no open trip            → FREE
 *   ASSIGNED / ACCEPTED     → LOADING   (given, the driver hasn't set off yet)
 *   ON_WAY / ON_SITE        → LOADING   (heading to or at the loading place)
 *   LOADED                  → UNLOADING (carrying the load)
 * (The board's own "Запланована" column is not a status: a truck lands there
 * when its day plan went out or a dispatcher put it there — `scheduled`.)
 * After loading a driver may set ON_WAY / ON_SITE again (on the road to /
 * at the unloading place): `loaded` (the trip was LOADED and not sent back
 * to ASSIGNED / ACCEPTED since) keeps such a truck in UNLOADING.
 */
export type BoardColumn = 'FREE' | 'LOADING' | 'UNLOADING';

export const BOARD_COLUMNS: BoardColumn[] = ['FREE', 'LOADING', 'UNLOADING'];

export function boardColumn(
  status: string | null | undefined,
  loaded = false,
): BoardColumn {
  switch (status) {
    case 'ON_WAY':
    case 'ON_SITE':
      return loaded ? 'UNLOADING' : 'LOADING';
    case 'LOADED':
      return 'UNLOADING';
    case 'ASSIGNED':
    case 'ACCEPTED':
      return 'LOADING';
    default:
      return 'FREE';
  }
}

export interface BoardStop {
  id: string;
  type: string;
  order: number;
  name: string | null;
  address: string | null;
  coords: string | null;
  windowDate: string | null;
  windowStart: string | null;
  windowEnd: string | null;
  windowEndDate?: string | null;
}

/**
 * The stop the truck is working towards: the first loading place until the
 * load is on (status LOADED), then the first unloading place. Falls back to
 * the first / last stop when the trip has no stop of that type. `loaded`:
 * the load went on earlier (status back to ON_WAY / ON_SITE since).
 */
export function nextStop<T extends BoardStop>(
  stops: T[],
  status: string,
  loaded = false,
): T | null {
  if (stops.length === 0) return null;
  const sorted = [...stops].sort((a, b) => a.order - b.order);
  if (status === 'LOADED' || loaded) {
    return (
      sorted.find((s) => s.type === 'UNLOADING') ?? sorted[sorted.length - 1]
    );
  }
  return sorted.find((s) => s.type === 'LOADING') ?? sorted[0];
}

/**
 * "YYYY-MM-DD HH:mm" of `now` on the wall clock of `timeZone`. Stop windows
 * are stored as wall-clock strings with no zone, so they are compared with
 * the viewer's clock, not UTC. An unknown zone falls back to Europe/Warsaw.
 */
export function wallClock(now: Date, timeZone: string): string {
  const fmt = (tz: string) =>
    new Intl.DateTimeFormat('en-CA', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(now);
  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = fmt(timeZone);
  } catch {
    parts = fmt('Europe/Warsaw');
  }
  const get = (type: string) => parts.find((p) => p.type === type)?.value;
  return `${get('year')}-${get('month')}-${get('day')} ${get('hour')}:${get('minute')}`;
}

/**
 * Late = the window of the stop the truck is heading for has closed and the
 * driver hasn't reached it yet: not on site for a loading place, not
 * delivered for an unloading one. A stop with no date can't be late; with a
 * date but no time the whole day counts (late from the next day).
 */
export function isLate(
  stop: BoardStop | null,
  status: string,
  nowWallClock: string,
): boolean {
  if (!stop?.windowDate) return false;
  const reached =
    stop.type === 'LOADING'
      ? status === 'ON_SITE' || status === 'LOADED'
      : false;
  if (reached) return false;
  const until = stop.windowEnd ?? stop.windowStart ?? '23:59';
  // An overnight window (parking 18:00 → 06:00) ends on its own date.
  const endDate =
    stop.windowEnd && stop.windowEndDate ? stop.windowEndDate : stop.windowDate;
  return nowWallClock > `${endDate} ${until}`;
}

/**
 * Was the load on at some point in this run of the trip? The latest of its
 * LOADED / ASSIGNED / ACCEPTED events decides: a trip sent back to "not set
 * off" starts over. On site the trip itself says at which place it is
 * (`atUnloading`), whatever the history holds.
 */
export function wasLoaded(
  status: string,
  lastPhaseEvent: string | null | undefined,
  atUnloading?: boolean,
): boolean {
  if (status === 'ON_SITE' && atUnloading !== undefined) return atUnloading;
  return status === 'LOADED' || lastPhaseEvent === 'LOADED';
}
