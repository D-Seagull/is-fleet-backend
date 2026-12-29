import type { LatLng } from './geo';

const NUM = '(-?\\d{1,3}(?:\\.\\d+)?)';
const PAIR = `${NUM}\\s*[,;]\\s*\\+?${NUM}`;

const point = (lat: number, lng: number): LatLng | null =>
  Math.abs(lat) <= 85 && Math.abs(lng) <= 180 ? [lat, lng] : null;

const decode = (text: string): string => {
  let out = text;
  // A consent page carries the map's address encoded inside its own.
  for (let i = 0; i < 2; i++) {
    try {
      out = decodeURIComponent(out);
    } catch {
      break;
    }
  }
  return out;
};

/** 48°48'40.5"N 6°32'16.8"E, the way Google names a dropped pin. */
function fromDegrees(text: string): LatLng | null {
  const one = `(\\d{1,3})°\\s*(\\d{1,2})['′’]\\s*(\\d{1,2}(?:\\.\\d+)?)["″”]\\s*`;
  const m = text.match(new RegExp(`${one}([NS])[\\s,+]*${one}([EW])`));
  if (!m) return null;
  const deg = (i: number) => +m[i] + +m[i + 1] / 60 + +m[i + 2] / 3600;
  return point(
    deg(1) * (m[4] === 'S' ? -1 : 1),
    deg(5) * (m[8] === 'W' ? -1 : 1),
  );
}

/** One half without its letter: 49.6525 | 49.6525° | 49° 39.15' | 49°39'09" */
const HALF =
  '(-?\\d{1,3}(?:\\.\\d+)?)\\s*(°)?\\s*' +
  '(?:(\\d{1,2}(?:\\.\\d+)?)\\s*\'\\s*(?:(\\d{1,2}(?:\\.\\d+)?)\\s*"\\s*)?)?';
const LETTER = '([NSEW])';
/** "N 49.65 E 5.81", then "49.65N 5.81E" and no letters at all. */
const BEFORE = new RegExp(`^${LETTER}\\s*${HALF}[\\s,;]*${LETTER}\\s*${HALF}$`);
const AFTER = new RegExp(
  `^${HALF}(?:${LETTER}[\\s,;]*|[\\s,;]+)${HALF}${LETTER}?$`,
);

type Half = { side?: string; parts: (string | undefined)[] };
function halves(t: string): [Half, Half] | null {
  const b = t.match(BEFORE);
  if (b)
    return [
      { side: b[1], parts: b.slice(2, 6) },
      { side: b[6], parts: b.slice(7, 11) },
    ];
  const a = t.match(AFTER);
  return (
    a && [
      { side: a[5], parts: a.slice(1, 5) },
      { side: a[10], parts: a.slice(6, 10) },
    ]
  );
}

/** Coordinates the way navigators, papers and drivers write them. */
function fromWritten(text: string): LatLng | null {
  const t = text
    .toUpperCase()
    .replace(/\b(?:GPS|LATITUDE|LONGITUDE|LAT|LONG|LNG|LON)\b[.:=]*/g, ' ')
    .replace(/[()[\]]/g, ' ')
    .replace(/''|[″”“]/g, '"')
    .replace(/[′’‘]/g, "'")
    .replace(/º/g, '°')
    .trim();
  // "49,6525 5,8133": a comma for the point.
  const both =
    halves(t) ??
    (t.includes('.') ? null : halves(t.replace(/(\d),(\d{2,})/g, '$1.$2')));
  if (!both) return null;
  const [a, b] = both.map(({ side, parts: [whole = '', sign, min, sec] }) => {
    const size = Math.abs(+whole) + +(min ?? 0) / 60 + +(sec ?? 0) / 3600;
    return {
      side,
      // "55 040" is a Polish postcode, not a point in Russia.
      sure: !!side || !!sign || whole.includes('.'),
      value: +whole < 0 || side === 'S' || side === 'W' ? -size : size,
    };
  });
  if (!a.sure || !b.sure || !a.side !== !b.side) return null;
  const sides = `${a.side ?? 'N'}${b.side ?? 'E'}`;
  if (/^[NS][EW]$/.test(sides)) return point(a.value, b.value);
  return /^[EW][NS]$/.test(sides) ? point(b.value, a.value) : null;
}

/** The point in a Google Maps address: the place itself before the map's centre. */
function fromUrl(url: string): LatLng | null {
  for (const re of [
    new RegExp(`!3d${NUM}!4d${NUM}`),
    new RegExp(`[?&](?:q|query|ll|destination)=(?:loc:)?${PAIR}`),
    new RegExp(`/(?:place|search|dir)/+${PAIR}`),
    new RegExp(`@${PAIR}`),
  ]) {
    const m = url.match(re);
    const at = m && point(+m[1], +m[2]);
    if (at) return at;
  }
  return null;
}

/** Coordinates in what a person typed or pasted; null if there are none. */
export function parsePosition(text: string): LatLng | null {
  const plain = decode(text).trim();
  if (/https?:\/\//.test(plain)) return fromUrl(plain) ?? fromDegrees(plain);
  const m = plain.match(new RegExp(`^${PAIR}$`));
  return m ? point(+m[1], +m[2]) : fromWritten(plain);
}

/** The short link the Google Maps app shares, if the text has one. */
export const shortLink = (text: string): string | null =>
  text.match(/https:\/\/(?:maps\.app\.goo\.gl|goo\.gl\/maps)\/[\w-]+/)?.[0] ??
  null;

/** Coordinates of a short link: where it redirects to. Only Google is asked. */
export async function resolveShortLink(url: string): Promise<LatLng | null> {
  try {
    const res = await fetch(url, {
      redirect: 'manual',
      signal: AbortSignal.timeout(6000),
    });
    const to = res.headers.get('location');
    return to ? parsePosition(to) : null;
  } catch {
    return null;
  }
}

/** Coordinates in anything a person pastes, a short Google link included. */
export async function findPosition(text: string): Promise<LatLng | null> {
  const link = shortLink(text);
  return parsePosition(text) ?? (link ? resolveShortLink(link) : null);
}
