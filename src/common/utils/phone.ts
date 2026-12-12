/**
 * Strips whitespace, dashes, parens; ensures a leading `+`; validates 8–16 digits.
 * Returns the canonical E.164-ish form on success, or null if the input is
 * not parseable (callers decide whether to throw or silently bail).
 */
export function normalizePhone(input: string): string | null {
  if (typeof input !== 'string') return null;
  const cleaned = input.replace(/[^\d+]/g, '');
  const withPlus = cleaned.startsWith('+') ? cleaned : `+${cleaned}`;
  if (!/^\+\d{8,16}$/.test(withPlus)) return null;
  return withPlus;
}

/**
 * `@Transform(stripPhoneFormatting)` for phone fields: drops the spaces,
 * dashes, dots and parens people type ("+48 500 000 000" — the driver app's
 * own placeholder) before the format check, so only real garbage is a 400.
 * App Store review was rejected over exactly this (2026-12-12).
 */
export function stripPhoneFormatting({ value }: { value: unknown }): unknown {
  if (typeof value !== 'string') return value;
  const cleaned = value.replace(/[\s\-().]/g, '');
  // The phone field starts as "+48"; pasting a full "+48500000000" gives
  // "+48+48500000000". A later "+" starts the real number — keep from there.
  const lastPlus = cleaned.lastIndexOf('+');
  return lastPlus > 0 ? cleaned.slice(lastPlus) : cleaned;
}

/**
 * Log-safe form of a phone number: only the last 3 digits (`***567`).
 * Full numbers are personal data and never go to production logs.
 */
export function maskPhone(input: string | null | undefined): string {
  if (typeof input !== 'string') return 'INVALID';
  const digits = input.replace(/\D/g, '');
  if (digits.length < 3) return '***';
  return `***${digits.slice(-3)}`;
}
