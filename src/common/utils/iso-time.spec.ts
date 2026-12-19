import { isoOrUndefined } from './iso-time';

describe('isoOrUndefined', () => {
  it('formats dates and date strings', () => {
    expect(isoOrUndefined(new Date('2026-12-19T10:00:00Z'))).toBe(
      '2026-12-19T10:00:00.000Z',
    );
    expect(isoOrUndefined('2026-12-19T10:00:00Z')).toBe(
      '2026-12-19T10:00:00.000Z',
    );
  });
  it('never throws on missing or invalid values', () => {
    expect(isoOrUndefined(undefined)).toBeUndefined();
    expect(isoOrUndefined(null)).toBeUndefined();
    expect(isoOrUndefined('nope')).toBeUndefined();
  });
});
