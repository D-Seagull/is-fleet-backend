/**
 * Which of several open trips is the one the driver is doing *now*.
 *
 * A manager may queue the next load while the current one is still running,
 * so "newest open trip" is wrong: it would put a freshly ASSIGNED order in
 * front of the one already on the road. Rule, shared by every client:
 *   1. furthest along wins (ON_SITE at unloading > LOADED > ON_SITE at loading
 *      > ON_WAY > ACCEPTED > ASSIGNED);
 *   2. same status → the OLDEST first (loads are done in the order given).
 * Every other open trip is "queued": listed under В черзі; the manager can
 * already write in its chat, the driver only reads it until it's current.
 */
export const OPEN_TRIP_STATUSES = [
  'ASSIGNED',
  'ACCEPTED',
  'ON_WAY',
  'ON_SITE',
  'LOADED',
] as const;

const PROGRESS_RANK: Record<string, number> = {
  LOADED: 5,
  ON_SITE: 4,
  ON_WAY: 3,
  ACCEPTED: 2,
  ASSIGNED: 1,
};

interface Progress {
  status: string;
  atUnloading?: boolean;
  createdAt: Date;
}

function progressRank(trip: Progress): number {
  if (trip.status === 'ON_SITE' && trip.atUnloading) return 6;
  return PROGRESS_RANK[trip.status] ?? 0;
}

/**
 * Is an "on site" driver at the unloading place? The app says so itself; an
 * older app sends just ON_SITE, then: unchanged if already on site, else
 * unloading once the load went on in this run (`lastMilestone` = the latest
 * of LOADED / ASSIGNED / ACCEPTED in the trip's history).
 */
export function resolveAtUnloading(
  before: { status: string; atUnloading?: boolean },
  asked: boolean | undefined,
  lastMilestone: string | null | undefined,
): boolean {
  if (asked !== undefined) return asked;
  if (before.status === 'ON_SITE') return !!before.atUnloading;
  return before.status === 'LOADED' || lastMilestone === 'LOADED';
}

/** Translation key of a trip's status (the two "on site" places differ). */
export function tripStatusKey(status: string, atUnloading?: boolean): string {
  return status === 'ON_SITE' && atUnloading
    ? 'tripStatus.ON_SITE_UNLOADING'
    : `tripStatus.${status}`;
}

export function sortByProgress<T extends Progress>(trips: T[]): T[] {
  return [...trips].sort((a, b) => {
    const byStatus = progressRank(b) - progressRank(a);
    if (byStatus !== 0) return byStatus;
    return a.createdAt.getTime() - b.createdAt.getTime();
  });
}

/** Keep only a truck's current trip in its `trips` list (0 or 1 element). */
export function withCurrentTripOnly<T extends { trips?: Progress[] }>(
  truck: T,
): T {
  if (!truck.trips) return truck;
  return { ...truck, trips: sortByProgress(truck.trips).slice(0, 1) };
}
