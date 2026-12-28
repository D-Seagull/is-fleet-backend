import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac, timingSafeEqual } from 'crypto';
import type { Request } from 'express';

const DAY_MS = 24 * 60 * 60_000;
const dayOf = (time: number) =>
  new Date(time).toISOString().slice(0, 10).replaceAll('-', '');

/**
 * Lets a signed-in person's browser load map pictures by address alone. With
 * a login header each of them cost a second request (CORS preflight) and a
 * look into the database. Opens nothing but pictures of the public map, today
 * and tomorrow; the same for everyone all day, so the browser's cache works.
 */
@Injectable()
export class MapTicketService {
  constructor(private config: ConfigService) {}

  issue(now = Date.now()): string {
    const day = dayOf(now);
    return `${day}-${this.sign(day)}`;
  }

  check(ticket: unknown, now = Date.now()): boolean {
    if (typeof ticket !== 'string') return false;
    const [day, signature = ''] = ticket.split('-');
    if (day !== dayOf(now) && day !== dayOf(now - DAY_MS)) return false;
    const got = Buffer.from(signature);
    const right = Buffer.from(this.sign(day));
    return got.length === right.length && timingSafeEqual(got, right);
  }

  private sign(day: string) {
    return createHmac('sha256', this.config.getOrThrow<string>('JWT_SECRET'))
      .update(`map-ticket:${day}`)
      .digest('hex');
  }
}

@Injectable()
export class MapTicketGuard implements CanActivate {
  constructor(private tickets: MapTicketService) {}

  canActivate(context: ExecutionContext): boolean {
    const { query } = context.switchToHttp().getRequest<Request>();
    if (this.tickets.check(query.ticket)) return true;
    throw new UnauthorizedException();
  }
}
