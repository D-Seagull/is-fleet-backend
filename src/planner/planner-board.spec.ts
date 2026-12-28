import {
  boardColumn,
  isLate,
  nextStop,
  wallClock,
  wasLoaded,
  type BoardStop,
} from './planner-board';

const stop = (
  id: string,
  type: string,
  order: number,
  window: Partial<BoardStop> = {},
): BoardStop => ({
  id,
  type,
  order,
  name: null,
  address: id,
  coords: null,
  windowDate: null,
  windowStart: null,
  windowEnd: null,
  ...window,
});

describe('planner board', () => {
  describe('boardColumn', () => {
    it('puts a truck without an open trip in FREE', () => {
      expect(boardColumn(null)).toBe('FREE');
      expect(boardColumn('DELIVERED')).toBe('FREE');
    });

    it('puts a trip the driver has not set off on in LOADING', () => {
      expect(boardColumn('ASSIGNED')).toBe('LOADING');
      expect(boardColumn('ACCEPTED')).toBe('LOADING');
    });

    it('puts on-the-way and on-site in LOADING, loaded in UNLOADING', () => {
      expect(boardColumn('ON_WAY')).toBe('LOADING');
      expect(boardColumn('ON_SITE')).toBe('LOADING');
      expect(boardColumn('LOADED')).toBe('UNLOADING');
    });
  });

  describe('nextStop', () => {
    const stops = [
      stop('unload', 'UNLOADING', 2),
      stop('ferry', 'WAYPOINT', 1),
      stop('load', 'LOADING', 0),
    ];

    it('is the first loading place until the load is on', () => {
      expect(nextStop(stops, 'ON_WAY')?.id).toBe('load');
      expect(nextStop(stops, 'ASSIGNED')?.id).toBe('load');
    });

    it('is the first unloading place once loaded', () => {
      expect(nextStop(stops, 'LOADED')?.id).toBe('unload');
    });

    it('falls back to the first / last stop, and to null with no stops', () => {
      const onlyWaypoints = [
        stop('a', 'WAYPOINT', 0),
        stop('b', 'WAYPOINT', 1),
      ];
      expect(nextStop(onlyWaypoints, 'ON_WAY')?.id).toBe('a');
      expect(nextStop(onlyWaypoints, 'LOADED')?.id).toBe('b');
      expect(nextStop([], 'ON_WAY')).toBeNull();
    });
  });

  describe('wallClock', () => {
    it('reads the time on the wall clock of the zone', () => {
      // 2026-12-19 14:05 UTC = 15:05 in Warsaw (CET).
      const now = new Date('2026-12-19T14:05:00Z');
      expect(wallClock(now, 'Europe/Warsaw')).toBe('2026-12-19 15:05');
      expect(wallClock(now, 'Europe/London')).toBe('2026-12-19 14:05');
    });

    it('falls back to Warsaw for an unknown zone', () => {
      const now = new Date('2026-12-19T23:30:00Z');
      expect(wallClock(now, 'Not/AZone')).toBe('2026-12-20 00:30');
    });
  });

  describe('isLate', () => {
    const load = stop('load', 'LOADING', 0, {
      windowDate: '2026-12-19',
      windowStart: '13:00',
      windowEnd: '15:00',
    });
    const unload = stop('unload', 'UNLOADING', 1, {
      windowDate: '2026-12-20',
      windowStart: '08:00',
    });

    it('is late when the window closed before the driver got there', () => {
      expect(isLate(load, 'ON_WAY', '2026-12-19 15:01')).toBe(true);
      expect(isLate(load, 'ON_WAY', '2026-12-19 15:00')).toBe(false);
    });

    it('is not late once on site at the loading place', () => {
      expect(isLate(load, 'ON_SITE', '2026-12-19 18:00')).toBe(false);
    });

    it('uses the window start when there is no end', () => {
      expect(isLate(unload, 'LOADED', '2026-12-20 08:01')).toBe(true);
      expect(isLate(unload, 'LOADED', '2026-12-20 07:59')).toBe(false);
    });

    it('counts the whole day when there is a date but no time', () => {
      const dayOnly = stop('d', 'UNLOADING', 0, { windowDate: '2026-12-20' });
      expect(isLate(dayOnly, 'LOADED', '2026-12-20 23:00')).toBe(false);
      expect(isLate(dayOnly, 'LOADED', '2026-12-21 00:00')).toBe(true);
    });

    it('lets an overnight window end on its end date', () => {
      const unloadNight = stop('n', 'UNLOADING', 0, {
        windowDate: '2026-12-20',
        windowStart: '22:00',
        windowEnd: '06:00',
        windowEndDate: '2026-12-21',
      });
      expect(isLate(unloadNight, 'LOADED', '2026-12-20 23:00')).toBe(false);
      expect(isLate(unloadNight, 'LOADED', '2026-12-21 06:01')).toBe(true);
    });

    it('is never late without a date', () => {
      expect(
        isLate(stop('x', 'LOADING', 0), 'ON_WAY', '2030-01-01 00:00'),
      ).toBe(false);
      expect(isLate(null, 'ON_WAY', '2030-01-01 00:00')).toBe(false);
    });
  });

  it('keeps a loaded truck heading to / at unloading in UNLOADING', () => {
    expect(boardColumn('ON_WAY', true)).toBe('UNLOADING');
    expect(boardColumn('ON_SITE', true)).toBe('UNLOADING');
    expect(boardColumn('ON_WAY')).toBe('LOADING');
    expect(wasLoaded('ON_WAY', 'LOADED')).toBe(true);
    expect(wasLoaded('ON_WAY', 'ACCEPTED')).toBe(false);
    expect(wasLoaded('LOADED', null)).toBe(true);
    // On site the trip knows its place, the history doesn't matter.
    expect(wasLoaded('ON_SITE', null, true)).toBe(true);
    expect(wasLoaded('ON_SITE', 'LOADED', false)).toBe(false);
    expect(wasLoaded('ON_WAY', 'LOADED', false)).toBe(true);
    const stops = [
      {
        id: 'l',
        type: 'LOADING',
        order: 0,
        name: null,
        address: null,
        coords: null,
        windowDate: null,
        windowStart: null,
        windowEnd: null,
      },
      {
        id: 'u',
        type: 'UNLOADING',
        order: 1,
        name: null,
        address: null,
        coords: null,
        windowDate: null,
        windowStart: null,
        windowEnd: null,
      },
    ];
    expect(nextStop(stops, 'ON_WAY', true)?.id).toBe('u');
    expect(nextStop(stops, 'ON_WAY')?.id).toBe('l');
  });
});
