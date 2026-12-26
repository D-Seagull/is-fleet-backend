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
  const spaced = plain.match(/^(-?\d{1,2}\.\d+)\s+(-?\d{1,3}\.\d+)$/);
  const pair = m ?? spaced;
  return pair ? point(+pair[1], +pair[2]) : fromDegrees(plain);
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
