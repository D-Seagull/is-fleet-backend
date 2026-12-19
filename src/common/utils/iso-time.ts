/** ISO string of a date-ish value, or undefined when it isn't a valid time (never throws). */
export function isoOrUndefined(value: unknown): string | undefined {
  if (value == null) return undefined;
  const d = value instanceof Date ? value : new Date(value as string | number);
  return Number.isNaN(d.getTime()) ? undefined : d.toISOString();
}
