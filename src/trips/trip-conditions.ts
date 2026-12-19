/**
 * Stop kinds of a trip. PARKING (a driver's overnight / pause stop) and
 * CROSSING (ferry / train / tunnel) came with the planner; LOADING and
 * UNLOADING still drive the trip's status flow, the others are along the way.
 */
export const STOP_TYPES = [
  'LOADING',
  'UNLOADING',
  'WAYPOINT',
  'PARKING',
  'CROSSING',
] as const;
export type StopTypeKey = (typeof STOP_TYPES)[number];

/**
 * Trip conditions: fixed keys the clients translate and show as chips (the
 * driver sees them). Details such as the temperature itself go in notes.
 */
export const TRIP_CONDITIONS = [
  'ADR',
  'TEMPERATURE',
  'PALLET_EXCHANGE',
  'STRAPS',
] as const;
export type TripCondition = (typeof TRIP_CONDITIONS)[number];

/** Known keys only, each once, in the canonical order. */
export function normaliseConditions(
  values: readonly string[] | null | undefined,
): TripCondition[] {
  const set = new Set(values ?? []);
  return TRIP_CONDITIONS.filter((c) => set.has(c));
}
