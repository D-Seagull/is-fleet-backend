import {
  resolveAtUnloading,
  sortByProgress,
  tripStatusKey,
  withCurrentTripOnly,
} from './trip-order';

const trip = (id: string, status: string, at: number) => ({
  id,
  status,
  createdAt: new Date(at),
});

describe('trip order', () => {
  it('puts the trip furthest along first, even if a newer one was assigned', () => {
    const sorted = sortByProgress([
      trip('queued', 'ASSIGNED', 3000),
      trip('road', 'ON_WAY', 1000),
      trip('next', 'ACCEPTED', 2000),
    ]);
    expect(sorted.map((t) => t.id)).toEqual(['road', 'next', 'queued']);
  });

  it('keeps loads in the order given when the status is the same', () => {
    const sorted = sortByProgress([
      trip('second', 'ACCEPTED', 2000),
      trip('first', 'ACCEPTED', 1000),
    ]);
    expect(sorted[0].id).toBe('first');
  });

  it('withCurrentTripOnly leaves just the current trip on a truck', () => {
    const truck = {
      id: 'tr1',
      trips: [trip('queued', 'ASSIGNED', 3000), trip('road', 'LOADED', 1000)],
    };
    expect(withCurrentTripOnly(truck).trips.map((t) => t.id)).toEqual(['road']);
  });
});

describe('on site: loading or unloading', () => {
  it('takes what the app says', () => {
    expect(resolveAtUnloading({ status: 'ON_WAY' }, true, null)).toBe(true);
    expect(resolveAtUnloading({ status: 'LOADED' }, false, 'LOADED')).toBe(
      false,
    );
  });

  it('works it out from the history for an older app', () => {
    expect(
      resolveAtUnloading({ status: 'ON_WAY' }, undefined, 'ACCEPTED'),
    ).toBe(false);
    expect(resolveAtUnloading({ status: 'ON_WAY' }, undefined, 'LOADED')).toBe(
      true,
    );
    expect(resolveAtUnloading({ status: 'LOADED' }, undefined, null)).toBe(
      true,
    );
  });

  it('keeps the place when an older app repeats "on site"', () => {
    const at = { status: 'ON_SITE', atUnloading: true };
    expect(resolveAtUnloading(at, undefined, null)).toBe(true);
  });

  it('names the two places apart', () => {
    expect(tripStatusKey('ON_SITE', false)).toBe('tripStatus.ON_SITE');
    expect(tripStatusKey('ON_SITE', true)).toBe('tripStatus.ON_SITE_UNLOADING');
    expect(tripStatusKey('LOADED', true)).toBe('tripStatus.LOADED');
  });

  it('a truck at unloading is ahead of one just loaded', () => {
    const at = { ...trip('at', 'ON_SITE', 2000), atUnloading: true };
    const sorted = sortByProgress([trip('loaded', 'LOADED', 1000), at]);
    expect(sorted[0].id).toBe('at');
  });
});
