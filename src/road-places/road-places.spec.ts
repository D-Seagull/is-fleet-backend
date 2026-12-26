import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import type { PrismaService } from '../prisma/prisma.service';
import { AlongRouteDto } from './dto/along-route.dto';
import {
  corridorBoxes,
  densify,
  kmBetween,
  locateOnLine,
  type LatLng,
} from './geo';
import { mergePieces, overpassQuery, toRow, type RoadPlaceRow } from './osm';
import { RoadPlacesService } from './road-places.service';
import { RoadPlacesSyncService } from './road-places-sync.service';

const POZNAN: LatLng = [52.41, 16.93];
const HANOVER: LatLng = [52.37, 9.73];

const row = (over: Partial<RoadPlaceRow>): RoadPlaceRow => ({
  id: 'OSM:way/1',
  source: 'OSM',
  kind: 'PARKING',
  country: 'DE',
  lat: 52,
  lng: 10,
  name: null,
  capacity: null,
  fee: null,
  guarded: null,
  amenities: [],
  openingHours: null,
  ...over,
});

describe('geo', () => {
  it('measures distance', () => {
    expect(kmBetween(POZNAN, HANOVER)).toBeGreaterThan(480);
    expect(kmBetween(POZNAN, HANOVER)).toBeLessThan(495);
  });

  it('finds how far off and how far along a point is', () => {
    const line: LatLng[] = [
      [52, 10],
      [52, 11],
      [52, 12],
    ];
    const { offKm, atKm } = locateOnLine([52.1, 11.5], line);
    expect(offKm).toBeCloseTo(11.1, 0);
    expect(atKm).toBeCloseTo(kmBetween([52, 10], [52, 11.5]), 0);
  });

  it('measures to the end when the point is past it', () => {
    const { offKm, atKm } = locateOnLine(
      [52, 9.9],
      [
        [52, 10],
        [52, 11],
      ],
    );
    expect(atKm).toBe(0);
    expect(offKm).toBeCloseTo(6.85, 1);
  });

  it('survives two equal points in a row', () => {
    const p: LatLng = [52, 10];
    expect(locateOnLine([52.1, 10], [p, p]).offKm).toBeCloseTo(11.1, 0);
  });

  it('every point of the corridor is in one of the boxes', () => {
    const line = densify([POZNAN, HANOVER]);
    const boxes = corridorBoxes(line, 10);
    expect(boxes.length).toBeGreaterThan(2);
    for (const [lat, lng] of line) {
      for (const d of [-0.08, 0.08]) {
        expect(
          boxes.some(
            (b) =>
              lat + d >= b.minLat &&
              lat + d <= b.maxLat &&
              lng >= b.minLng &&
              lng <= b.maxLng,
          ),
        ).toBe(true);
      }
    }
  });
});

describe('OSM rows', () => {
  const el = (tags: Record<string, string>) => ({
    type: 'way',
    id: 7,
    center: { lat: 52, lon: 10 },
    tags,
  });

  it('reads fee as paid, free or unknown', () => {
    const fee = (tags: Record<string, string>) =>
      toRow(el(tags), 'DE', 'PARKING')?.fee;
    expect(fee({ hgv: 'yes', fee: 'no' })).toBe(false);
    expect(fee({ hgv: 'yes', fee: 'yes' })).toBe(true);
    expect(fee({ hgv: 'yes', fee: '09:00-18:00' })).toBe(true);
    expect(fee({ hgv: 'yes' })).toBeNull();
    expect(fee({ hgv: 'yes', fee: 'no', 'fee:hgv': 'yes' })).toBe(true);
  });

  it('counts places only when they are for trucks', () => {
    const cap = (tags: Record<string, string>) =>
      toRow(el(tags), 'DE', 'PARKING')?.capacity;
    expect(cap({ hgv: 'designated', capacity: '40' })).toBe(40);
    expect(cap({ hgv: 'yes', capacity: '300' })).toBeNull();
    expect(cap({ hgv: 'yes', capacity: '300', 'capacity:hgv': '12' })).toBe(12);
  });

  it('drops places outside Europe or without a position', () => {
    expect(
      toRow({ type: 'node', id: 1, lat: -21, lon: 55 }, 'FR', 'PARKING'),
    ).toBeNull();
    expect(toRow({ type: 'node', id: 1 }, 'FR', 'PARKING')).toBeNull();
  });

  it('asks only for one country and big industrial zones', () => {
    const q = overpassQuery('PL', 'INDUSTRIAL');
    expect(q).toContain('"ISO3166-1"="PL"');
    expect(q).toContain('length()>3000');
  });

  it('takes lay-bys as places where trucks are not confirmed', () => {
    expect(overpassQuery('FR', 'REST_AREA')).toContain('"parking"="layby"');
  });

  it('joins pieces of one parking and adds their places', () => {
    const [one, ...rest] = mergePieces([
      row({ id: 'OSM:way/1', capacity: 10 }),
      row({ id: 'OSM:way/2', lat: 52.0003, capacity: 15, fee: false }),
      row({ id: 'OSM:way/3', lat: 52.0002, name: 'Autohof' }),
    ]);
    expect(rest).toHaveLength(0);
    expect(one).toMatchObject({
      id: 'OSM:way/2',
      capacity: 25,
      fee: false,
      name: 'Autohof',
    });
  });

  it('keeps the two sides of a motorway apart', () => {
    expect(
      mergePieces([
        row({ id: 'OSM:way/1' }),
        row({ id: 'OSM:way/2', lat: 52.001 }),
      ]),
    ).toHaveLength(2);
    expect(
      mergePieces([
        row({ id: 'OSM:way/1', name: 'Nord' }),
        row({ id: 'OSM:way/2', name: 'Süd', lat: 52.0002 }),
      ]),
    ).toHaveLength(2);
  });
});

describe('AlongRouteDto', () => {
  const errors = (body: object) =>
    validateSync(plainToInstance(AlongRouteDto, body)).length;

  it('checks the line, distance and kinds', () => {
    const line = [POZNAN, HANOVER];
    expect(errors({ line, km: 10, kinds: ['PARKING'] })).toBe(0);
    expect(errors({ line: [POZNAN], km: 10 })).toBe(1);
    expect(errors({ line: [POZNAN, [1, 'x']], km: 10 })).toBe(1);
    expect(errors({ line, km: 500 })).toBe(1);
    expect(errors({ line, km: 10, kinds: ['HOTEL'] })).toBe(1);
  });
});

describe('RoadPlacesService.along', () => {
  it('returns only places near the line, in driving order', async () => {
    const findMany = jest
      .fn()
      .mockResolvedValue([
        row({ id: 'late', lat: 52.02, lng: 11.8 }),
        row({ id: 'far', lat: 52.4, lng: 11 }),
        row({ id: 'early', lat: 52.01, lng: 10.2 }),
      ]);
    const service = new RoadPlacesService({
      roadPlace: { findMany },
    } as unknown as PrismaService);
    const res = await service.along({
      line: [
        [52, 10],
        [52, 12],
      ],
      km: 5,
    });
    expect(res.places.map((p) => p.id)).toEqual(['early', 'late']);
    expect(res.places[0].offKm).toBe(1.1);
    expect(res.truncated).toBe(false);
  });
});

describe('RoadPlacesSyncService', () => {
  const realFetch = global.fetch;
  afterEach(() => {
    global.fetch = realFetch;
  });

  const setup = (old: number, body: object, ok = true) => {
    const tx = { roadPlace: { deleteMany: jest.fn(), createMany: jest.fn() } };
    const prisma = {
      roadPlace: { count: jest.fn().mockResolvedValue(old) },
      $transaction: jest.fn((fn: (t: typeof tx) => unknown) => fn(tx)),
    };
    global.fetch = jest.fn().mockResolvedValue({
      ok,
      status: ok ? 200 : 504,
      json: () => Promise.resolve(body),
    });
    return {
      tx,
      sync: new RoadPlacesSyncService(prisma as unknown as PrismaService),
    };
  };
  const elements = [
    { type: 'node', id: 1, lat: 52, lon: 20, tags: { hgv: 'yes' } },
  ];

  it('replaces the rows of that country and kind', async () => {
    const { tx, sync } = setup(1, { elements });
    await expect(sync.syncOne('PL', 'PARKING', 0)).resolves.toBe(1);
    expect(tx.roadPlace.deleteMany).toHaveBeenCalledWith({
      where: { source: 'OSM', country: 'PL', kind: 'PARKING' },
    });
    expect(tx.roadPlace.createMany).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['a busy server', 1, {}, false],
    ['a cut-off answer', 1, { elements, remark: 'timed out' }, true],
    ['a suspiciously small answer', 100, { elements }, true],
    ['an empty answer', 1, { elements: [] }, true],
  ])('keeps the old rows after %s', async (_name, old, body, ok) => {
    const { tx, sync } = setup(old, body, ok);
    const failed = await sync.syncAll(['PL'], ['PARKING'], 0);
    expect(failed).toEqual(['PL PARKING']);
    expect(tx.roadPlace.deleteMany).not.toHaveBeenCalled();
  });
});
