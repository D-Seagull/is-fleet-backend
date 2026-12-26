/** [lat, lng] in degrees. */
export type LatLng = [number, number];

const KM_PER_DEG = 111.32;
const rad = (deg: number) => (deg * Math.PI) / 180;

/** Distance in km; flat-earth maths, exact enough below ~100 km. */
export function kmBetween(a: LatLng, b: LatLng): number {
  const k = Math.cos(rad((a[0] + b[0]) / 2));
  return Math.hypot((a[0] - b[0]) * KM_PER_DEG, (a[1] - b[1]) * KM_PER_DEG * k);
}

/** Cut long legs so every piece is at most `maxKm` (a straight leg may be 1000 km). */
export function densify(line: LatLng[], maxKm = 50): LatLng[] {
  const out: LatLng[] = line.slice(0, 1);
  for (let i = 1; i < line.length; i++) {
    const [a, b] = [line[i - 1], line[i]];
    const n = Math.max(1, Math.ceil(kmBetween(a, b) / maxKm));
    for (let s = 1; s <= n; s++) {
      out.push([
        a[0] + ((b[0] - a[0]) * s) / n,
        a[1] + ((b[1] - a[1]) * s) / n,
      ]);
    }
  }
  return out;
}

export interface Box {
  minLat: number;
  maxLat: number;
  minLng: number;
  maxLng: number;
}

/** Boxes that cover the line plus `padKm` around it, one per ~`stepKm`. */
export function corridorBoxes(
  line: LatLng[],
  padKm: number,
  stepKm = 100,
): Box[] {
  const boxes: Box[] = [];
  let from = 0;
  let run = 0;
  const close = (to: number) => {
    const part = line.slice(from, to + 1);
    const lats = part.map((p) => p[0]);
    const lngs = part.map((p) => p[1]);
    const maxAbsLat = Math.max(...lats.map(Math.abs));
    const dLat = padKm / KM_PER_DEG;
    const dLng = padKm / (KM_PER_DEG * Math.cos(rad(maxAbsLat + dLat)));
    boxes.push({
      minLat: Math.min(...lats) - dLat,
      maxLat: Math.max(...lats) + dLat,
      minLng: Math.min(...lngs) - dLng,
      maxLng: Math.max(...lngs) + dLng,
    });
    from = to;
    run = 0;
  };
  for (let i = 1; i < line.length; i++) {
    run += kmBetween(line[i - 1], line[i]);
    if (run >= stepKm || i === line.length - 1) close(i);
  }
  return boxes;
}

/** How far a point is from the line, and how far along the line that is (km). */
export function locateOnLine(
  p: LatLng,
  line: LatLng[],
): { offKm: number; atKm: number } {
  let best = { offKm: Infinity, atKm: 0 };
  let start = 0;
  const kLng = KM_PER_DEG * Math.cos(rad(p[0]));
  // Kilometres east / north of the point itself.
  const xy = (q: LatLng) => [(q[1] - p[1]) * kLng, (q[0] - p[0]) * KM_PER_DEG];
  for (let i = 1; i < line.length; i++) {
    const [ax, ay] = xy(line[i - 1]);
    const [bx, by] = xy(line[i]);
    const len2 = (bx - ax) ** 2 + (by - ay) ** 2;
    const t = len2
      ? Math.min(1, Math.max(0, -(ax * (bx - ax) + ay * (by - ay)) / len2))
      : 0;
    const offKm = Math.hypot(ax + t * (bx - ax), ay + t * (by - ay));
    const leg = kmBetween(line[i - 1], line[i]);
    if (offKm < best.offKm) best = { offKm, atKm: start + t * leg };
    start += leg;
  }
  return best;
}

/** Drop the points that barely change the line (Douglas–Peucker). */
function thin(line: LatLng[], tolKm: number): LatLng[] {
  const keep = new Uint8Array(line.length);
  keep[0] = keep[line.length - 1] = 1;
  const todo: [number, number][] = [[0, line.length - 1]];
  while (todo.length) {
    const [a, b] = todo.pop()!;
    let far = -1;
    let max = tolKm;
    for (let i = a + 1; i < b; i++) {
      const { offKm } = locateOnLine(line[i], [line[a], line[b]]);
      if (offKm > max) [far, max] = [i, offKm];
    }
    if (far < 0) continue;
    keep[far] = 1;
    todo.push([a, far], [far, b]);
  }
  return line.filter((_, i) => keep[i]);
}

/** The same line in at most `maxPoints` points, as exact as that allows. */
export function simplify(line: LatLng[], maxPoints: number): LatLng[] {
  let out = line;
  for (let tol = 0.02; out.length > maxPoints; tol *= 2) out = thin(line, tol);
  return out;
}
