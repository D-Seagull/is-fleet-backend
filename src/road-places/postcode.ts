import { ROAD_PLACE_COUNTRIES } from './road-places-sync.service';

export interface Postcode {
  /** As the search reads it: without the country. */
  code: string;
  /** ISO 3166-1 alpha-2; null = the same digits exist in several countries. */
  country: string | null;
}

export const EUROPE = ROAD_PLACE_COUNTRIES;

/** What people write before the code instead of the ISO letters. */
const OLD_PREFIX: Record<string, string> = {
  A: 'AT',
  B: 'BE',
  D: 'DE',
  E: 'ES',
  F: 'FR',
  H: 'HU',
  I: 'IT',
  L: 'LU',
  N: 'NO',
  P: 'PT',
  S: 'SE',
  SLO: 'SI',
  UK: 'GB',
};

/** For comparing: "LV-1005" and "1005", "8011 PB" and "8011PB". */
export const plainCode = (code: string): string =>
  code
    .toUpperCase()
    .replace(/^\s*[A-Z]{2}-(?=\d)/, '')
    .replace(/[\s-]/g, '');

/** A country's own way of writing it. */
function countryByShape(code: string): string | null {
  if (/^\d{2}-\d{3}$/.test(code)) return 'PL';
  if (/^\d{4}-\d{3}$/.test(code)) return 'PT';
  if (/^\d{4} ?[A-Z]{2}$/.test(code)) return 'NL';
  if (/^(D6W|[A-Z]\d{2}) ?[A-Z\d]{4}$/.test(code)) return 'IE';
  if (/^[A-Z]{1,2}\d[A-Z\d]?( ?\d[A-Z]{2})?$/.test(code)) return 'GB';
  return null;
}

/** Czechs, Slovaks, Swedes and Greeks write "253 01"; "25301" finds nothing. */
const spaced = (code: string, country: string): string =>
  ['CZ', 'SK', 'SE', 'GR'].includes(country)
    ? code.replace(/^(\d{3})(\d{2})$/, '$1 $2')
    : code;

/** A text that is nothing but a postcode: "55-040", "DE 55116", "CT17 9TJ". */
export function readPostcode(text: string): Postcode | null {
  const t = text.trim().toUpperCase().replace(/\s+/g, ' ');
  // Three digits after it, so that London's "E14" is not Spain.
  const m = t.match(
    /^([A-Z]{1,3})[ -]?(\d{2}-\d{3}|\d{3}[\d -]*(?: ?[A-Z]{2})?)$/,
  );
  const country = m && (OLD_PREFIX[m[1]] ?? m[1]);
  if (m && country && EUROPE.includes(country))
    return { code: spaced(m[2], country), country };
  const british = t.match(/^(?:GB|UK)[ -](.+)$/)?.[1];
  if (british && countryByShape(british) === 'GB')
    return { code: british, country: 'GB' };
  // A British code cut short, "DE74 2": the area before the space.
  const cut = t.match(/^([A-Z]{1,2}\d[A-Z\d]?) \d$/)?.[1];
  if (cut) return { code: cut, country: 'GB' };
  const polish = t.match(/^(\d{2}) (\d{3})$/);
  if (polish) return { code: `${polish[1]}-${polish[2]}`, country: 'PL' };
  const own = countryByShape(t);
  if (own) return { code: t, country: own };
  return /^\d{3} ?\d{1,3}$/.test(t) ? { code: t, country: null } : null;
}
