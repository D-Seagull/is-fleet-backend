import { shiftStops } from './shift-stops';

const stop = (type: string, windowDate: string | null, end?: string) => ({
  type,
  windowDate,
  windowEndDate: end ?? null,
});

describe('shiftStops', () => {
  const route = [
    stop('LOADING', '2026-12-30'),
    stop('PARKING', '2026-12-30', '2026-12-31'),
    stop('UNLOADING', '2026-12-31'),
  ];

  it('moves every dated stop, over the new year too', () => {
    expect(
      shiftStops([...route, stop('WAYPOINT', null)], false, 2)?.map((s) => [
        s.windowDate,
        s.windowEndDate,
      ]),
    ).toEqual([
      ['2027-01-01', null],
      ['2027-01-01', '2027-01-02'],
      ['2027-01-02', null],
    ]);
  });

  it('keeps a loading that is done, and never goes before it', () => {
    expect(shiftStops(route, true, 1)?.map((s) => s.type)).toEqual([
      'PARKING',
      'UNLOADING',
    ]);
    expect(shiftStops(route, true, -1)).toBeNull();
  });

  it('has nothing to move without dates or days', () => {
    expect(shiftStops(route, false, 0)).toBeNull();
    expect(shiftStops([stop('LOADING', null)], false, 3)).toBeNull();
  });
});
