import type { ConfigService } from '@nestjs/config';
import { MapTicketService } from './map-ticket.service';

const service = (secret = 's') =>
  new MapTicketService({
    getOrThrow: () => secret,
  } as unknown as ConfigService);
const NOW = Date.UTC(2026, 11, 28, 12);
const DAY = 24 * 60 * 60_000;

describe('MapTicketService', () => {
  it('is the same all day, so pictures stay in the browser cache', () => {
    expect(service().issue(NOW)).toBe(service().issue(NOW + 60 * 60_000));
  });

  it('opens the map today and tomorrow, not later', () => {
    const ticket = service().issue(NOW);
    expect(service().check(ticket, NOW)).toBe(true);
    expect(service().check(ticket, NOW + DAY)).toBe(true);
    expect(service().check(ticket, NOW + 2 * DAY)).toBe(false);
  });

  it('refuses a forged one', () => {
    const [day, signature] = service().issue(NOW).split('-');
    for (const bad of [
      undefined,
      ['a'],
      '',
      day,
      `${day}-`,
      `${day}-${'0'.repeat(64)}`,
      `20261227-${signature}`,
      service('other').issue(NOW),
    ])
      expect(service().check(bad, NOW)).toBe(false);
  });
});
