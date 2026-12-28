import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { decodeLine } from './flexible-polyline';
import { simplify, type LatLng } from './geo';
import { HereQuotaService } from './here-quota.service';

export interface RouteOptions {
  /** Metres, metres, tonnes. */
  height?: number;
  length?: number;
  weight?: number;
  avoidFerries?: boolean;
}

/** A European tractor with a semi-trailer at its legal limits. */
const LEGAL = { height: 4, length: 16.5, weight: 40 };

export interface RouteLeg {
  km: number;
  minutes: number;
}

export interface TruckRoute extends RouteLeg {
  line: LatLng[];
  /** Between each two points asked for, in order. */
  legs: RouteLeg[];
  /** Signs this truck breaks on the way, "3.5 t", "4 m"; mostly at a stop. */
  limits: string[];
}

interface HereNotice {
  code?: string;
  severity?: string;
  details?: {
    maxGrossWeight?: number;
    maxWeight?: { value?: number };
    maxWeightPerAxle?: number;
    maxHeight?: number;
    maxWidth?: number;
    maxLength?: number;
  }[];
}

interface HereAnswer {
  routes?: {
    sections: {
      summary: { duration: number; length: number };
      polyline: string;
      /** `waypoint` = one of our points; a ferry's harbour has none. */
      arrival: { place: { waypoint?: number } };
      notices?: HereNotice[];
    }[];
  }[];
}

const legOf = (s: { length: number; duration: number }): RouteLeg => ({
  km: Math.round(s.length / 1000),
  minutes: Math.round(s.duration / 60),
});

/** HERE counts in centimetres and kilograms. */
function limitsOf(notices: HereNotice[]): string[] {
  const found = notices
    .filter((n) => n.severity === 'critical')
    .flatMap((n) => n.details ?? [])
    .flatMap((d) => {
      const kg = d.maxGrossWeight ?? d.maxWeight?.value ?? d.maxWeightPerAxle;
      const cm = d.maxHeight ?? d.maxWidth ?? d.maxLength;
      return [
        ...(kg ? [`${kg / 1000} t`] : []),
        ...(cm ? [`${cm / 100} m`] : []),
      ];
    });
  return [...new Set(found)];
}

/** The road a truck would take, from HERE. */
@Injectable()
export class TruckRouteService {
  private readonly logger = new Logger(TruckRouteService.name);

  constructor(
    private config: ConfigService,
    private quota: HereQuotaService,
  ) {}

  /** null = no key, or HERE has no route: the map shows a straight line. */
  async route(
    points: LatLng[],
    options: RouteOptions = {},
  ): Promise<TruckRoute | null> {
    const key = this.config.get<string>('HERE_API_KEY');
    if (!key || !(await this.quota.take('here-route'))) return null;
    const stops = points.map((p) => p.join(','));
    const query = new URLSearchParams({
      transportMode: 'truck',
      origin: stops[0],
      destination: stops[stops.length - 1],
      return: 'polyline,summary',
      // The plan is for tomorrow: a jam of this minute only misleads.
      departureTime: 'any',
      'vehicle[height]': String(
        Math.round((options.height ?? LEGAL.height) * 100),
      ),
      'vehicle[length]': String(
        Math.round((options.length ?? LEGAL.length) * 100),
      ),
      'vehicle[width]': '255',
      'vehicle[grossWeight]': String(
        Math.round((options.weight ?? LEGAL.weight) * 1000),
      ),
      'vehicle[weightPerAxle]': '11500',
      // Metres a second: 85 km/h.
      'vehicle[speedCap]': '23.6',
      apiKey: key,
    });
    for (const via of stops.slice(1, -1)) query.append('via', via);
    // No "avoid tolls": a 40 t truck pays on most German roads, and the way
    // around them is twice as long.
    if (options.avoidFerries) query.append('avoid[features]', 'ferry');
    try {
      const res = await fetch(
        `https://router.hereapi.com/v8/routes?${query.toString()}`,
        { signal: AbortSignal.timeout(15_000) },
      );
      if (!res.ok) {
        // Never the address: it carries the key.
        this.logger.warn(`HERE route: HTTP ${res.status}`);
        return null;
      }
      const sections = ((await res.json()) as HereAnswer).routes?.[0]?.sections;
      if (!sections?.length) return null;
      const line = sections.flatMap((s) => decodeLine(s.polyline));
      if (line.length < 2) return null;
      const total = { length: 0, duration: 0 };
      const legs: RouteLeg[] = [];
      let leg = { length: 0, duration: 0 };
      sections.forEach((s, i) => {
        for (const sum of [total, leg]) {
          sum.length += s.summary.length;
          sum.duration += s.summary.duration;
        }
        // A ferry cuts the road between two stops into several sections.
        if (
          i === sections.length - 1 ||
          s.arrival.place.waypoint !== undefined
        ) {
          legs.push(legOf(leg));
          leg = { length: 0, duration: 0 };
        }
      });
      return {
        line: simplify(line, 1500),
        ...legOf(total),
        legs,
        limits: limitsOf(sections.flatMap((s) => s.notices ?? [])),
      };
    } catch (e) {
      this.logger.warn(
        `HERE route failed: ${e instanceof Error ? e.name : 'unknown'}`,
      );
      return null;
    }
  }
}
