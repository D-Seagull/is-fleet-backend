import type { LatLng } from './geo';

const ALPHABET =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

/** HERE's packed line ("flexible polyline") to points; heights are dropped. */
export function decodeLine(text: string): LatLng[] {
  let i = 0;
  // Not with bit shifts: they are cut at 32 bits.
  const next = () => {
    let value = 0;
    for (let unit = 1; ; unit *= 32) {
      const part = ALPHABET.indexOf(text[i++] ?? '');
      if (part < 0) throw new Error('bad polyline');
      value += (part % 32) * unit;
      if (part < 32) return value;
    }
  };
  const step = () => {
    const v = next();
    return v % 2 ? -(v + 1) / 2 : v / 2;
  };
  if (next() !== 1) throw new Error('unknown polyline version');
  const header = next();
  const factor = 10 ** (header % 16);
  const third = Math.floor(header / 16) % 8 > 0;
  const line: LatLng[] = [];
  let lat = 0;
  let lng = 0;
  while (i < text.length) {
    lat += step();
    lng += step();
    if (third) step();
    line.push([lat / factor, lng / factor]);
  }
  return line;
}
