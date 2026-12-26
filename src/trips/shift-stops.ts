/** "YYYY-MM-DD" + n days. */
const addDays = (date: string, n: number): string => {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

type DatedStop = {
  type: string;
  windowDate: string | null;
  windowEndDate: string | null;
};

/**
 * The stops (in route order) that move when a trip is dragged `days` along
 * the calendar, with their new dates. Once the load is on, the loadings
 * before the first unloading have already happened and keep their dates.
 * Null = nothing to move, or a stop would land before a loading that is done.
 *
 * The web app previews the same rule (`shiftTrip` in lib/planner-calendar.ts).
 */
export function shiftStops<T extends DatedStop>(
  stops: T[],
  loaded: boolean,
  days: number,
): T[] | null {
  const firstUnloading = stops.findIndex((s) => s.type === 'UNLOADING');
  const lead = firstUnloading === -1 ? stops : stops.slice(0, firstUnloading);
  const done = loaded ? lead.map((s) => s.type).lastIndexOf('LOADING') + 1 : 0;
  const lastDone = stops
    .slice(0, done)
    .flatMap((s) => [s.windowDate, s.windowEndDate])
    .filter((d): d is string => !!d)
    .sort()
    .at(-1);
  const moved = stops
    .slice(done)
    .filter((s) => !!s.windowDate)
    .map((s) => ({
      ...s,
      windowDate: addDays(s.windowDate!, days),
      windowEndDate: s.windowEndDate ? addDays(s.windowEndDate, days) : null,
    }));
  if (days === 0 || moved.length === 0) return null;
  if (lastDone && moved.some((s) => s.windowDate < lastDone)) return null;
  return moved;
}
