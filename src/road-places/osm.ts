import { kmBetween } from './geo';

export const ROAD_PLACE_KINDS = ['PARKING', 'REST_AREA', 'INDUSTRIAL'] as const;
export type RoadPlaceKind = (typeof ROAD_PLACE_KINDS)[number];

export interface OsmElement {
  type: string;
  id: number;
  lat?: number;
  lon?: number;
  center?: { lat: number; lon: number };
  tags?: Record<string, string>;
}

export interface RoadPlaceRow {
  id: string;
  source: string;
  kind: RoadPlaceKind;
  country: string;
  lat: number;
  lng: number;
  name: string | null;
  capacity: number | null;
  fee: boolean | null;
  guarded: boolean | null;
  amenities: string[];
  openingHours: string | null;
}

/**
 * Industrial zones only from this perimeter (metres): most of
 * landuse=industrial is one plant or warehouse, no place to look for a stop.
 */
export const MIN_INDUSTRIAL_PERIMETER_M = 3000;

/** Overpass query for one country and kind. */
export function overpassQuery(country: string, kind: RoadPlaceKind): string {
  const what = {
    PARKING:
      'nwr["amenity"="parking"]["hgv"~"^(yes|designated|only)$"](area.a);',
    // Lay-bys too: the pull-offs along national roads, rarely tagged for trucks.
    REST_AREA:
      'nwr["highway"~"^(rest_area|services)$"]["hgv"!="no"]["access"!~"^(no|private)$"](area.a);' +
      'nwr["amenity"="parking"]["parking"="layby"]["hgv"!~"^(no|yes|designated|only)$"]["access"!~"^(no|private)$"](area.a);',
    INDUSTRIAL: `way["landuse"="industrial"](area.a)(if:length()>${MIN_INDUSTRIAL_PERIMETER_M});`,
  }[kind];
  return `[out:json][timeout:240];area["ISO3166-1"="${country}"]["admin_level"="2"]->.a;(${what});out tags center;`;
}

/** yes / no tag; anything else that is filled in ("09:00-18:00") = yes. */
const yesNo = (v: string | undefined): boolean | null =>
  !v || v === 'unknown' ? null : v !== 'no';

const cut = (v: string | undefined, max: number) =>
  v?.trim().slice(0, max) || null;

const count = (v: string | undefined): number | null => {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 && n < 5000 ? n : null;
};

export function toRow(
  el: OsmElement,
  country: string,
  kind: RoadPlaceKind,
): RoadPlaceRow | null {
  const lat = el.lat ?? el.center?.lat;
  const lng = el.lon ?? el.center?.lon;
  // Europe only: the area of France includes its overseas departments.
  if (lat === undefined || lng === undefined) return null;
  if (lat < 34 || lat > 72 || lng < -12 || lng > 45) return null;
  const t = el.tags ?? {};
  if (['no', 'private'].includes(t.access) && !t.hgv) return null;
  return {
    id: `OSM:${el.type}/${el.id}`,
    source: 'OSM',
    kind,
    country,
    lat,
    lng,
    name: cut(t.name, 120),
    // Plain `capacity` counts cars too, so it is truck places only when the
    // whole parking is for trucks.
    capacity:
      count(t['capacity:hgv']) ??
      (['designated', 'only'].includes(t.hgv) ? count(t.capacity) : null),
    fee: yesNo(t['fee:hgv'] ?? t.fee),
    guarded: yesNo(t.supervised),
    amenities: [
      ...(t.toilets && t.toilets !== 'no' ? ['toilets'] : []),
      ...(t.shower && t.shower !== 'no' ? ['shower'] : []),
    ],
    openingHours: cut(t.opening_hours, 200),
  };
}

/** Pieces of one parking lie this close; the lot across the motorway doesn't. */
const SAME_PLACE_KM = 0.06;
/** …or this close with the same name. */
const SAME_NAME_KM = 0.25;

/**
 * OSM often draws one parking as several shapes (a row of places each). Join
 * them into one row. Lots on the two sides of a motorway stay apart: a driver
 * can only use the one on their side.
 */
export function mergePieces(rows: RoadPlaceRow[]): RoadPlaceRow[] {
  const out: RoadPlaceRow[] = [];
  // Grid of ~1 km, so a country isn't compared all with all.
  const grid = new Map<string, RoadPlaceRow[]>();
  const cell = (n: number) => Math.floor(n * 100);
  // Largest first: its position and id stand for the whole parking.
  const sorted = [...rows].sort(
    (a, b) => (b.capacity ?? 0) - (a.capacity ?? 0) || (a.id < b.id ? -1 : 1),
  );
  for (const row of sorted) {
    let same: RoadPlaceRow | undefined;
    for (let y = -1; y <= 1 && !same; y++) {
      for (let x = -1; x <= 1 && !same; x++) {
        same = grid
          .get(`${cell(row.lat) + y}:${cell(row.lng) + x}`)
          ?.find((o) => {
            const km = kmBetween([o.lat, o.lng], [row.lat, row.lng]);
            if (o.name && row.name && o.name !== row.name) return false;
            return (
              km <
              (o.name && o.name === row.name ? SAME_NAME_KM : SAME_PLACE_KM)
            );
          });
      }
    }
    if (!same) {
      const copy = { ...row };
      out.push(copy);
      const key = `${cell(row.lat)}:${cell(row.lng)}`;
      grid.set(key, [...(grid.get(key) ?? []), copy]);
      continue;
    }
    if (row.capacity) same.capacity = (same.capacity ?? 0) + row.capacity;
    same.name ??= row.name;
    same.fee ??= row.fee;
    same.guarded = same.guarded || row.guarded;
    same.openingHours ??= row.openingHours;
    same.amenities = [...new Set([...same.amenities, ...row.amenities])];
  }
  return out;
}
