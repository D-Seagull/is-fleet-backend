import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { simplify, type LatLng } from './geo';
import { askTomTom } from './tomtom';

/** The same for every truck; the rest comes from RouteOptions. */
const TRUCK = {
  travelMode: 'truck',
  vehicleCommercial: 'true',
  vehicleWidth: '2.55',
  vehicleAxleWeight: '11500',
  vehicleMaxSpeed: '85',
};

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
}

interface TomTomSummary {
  lengthInMeters: number;
  travelTimeInSeconds: number;
}

interface TomTomAnswer {
  routes?: {
    summary: TomTomSummary;
    legs: {
      summary: TomTomSummary;
      points: { latitude: number; longitude: number }[];
    }[];
  }[];
}

const legOf = (s: TomTomSummary): RouteLeg => ({
  km: Math.round(s.lengthInMeters / 1000),
  minutes: Math.round(s.travelTimeInSeconds / 60),
});

/** The road a truck would take, from TomTom (its older API: the Orbis one has no truck mode). */
@Injectable()
export class TruckRouteService {
  private readonly logger = new Logger(TruckRouteService.name);

  constructor(private config: ConfigService) {}

  /** null = no key, or TomTom has no route: the map shows a straight line. */
  async route(
    points: LatLng[],
    options: RouteOptions = {},
  ): Promise<TruckRoute | null> {
    const key = this.config.get<string>('TOMTOM_API_KEY');
    if (!key) return null;
    const stops = points.map((p) => p.join(',')).join(':');
    const query = new URLSearchParams({
      ...TRUCK,
      vehicleHeight: String(options.height ?? LEGAL.height),
      vehicleLength: String(options.length ?? LEGAL.length),
      vehicleWeight: String(
        Math.round((options.weight ?? LEGAL.weight) * 1000),
      ),
      routeType: 'fastest',
      // The plan is for tomorrow: a jam of this minute only misleads.
      traffic: 'false',
      key,
    });
    // No "avoid tolls": a 40 t truck pays on most German roads, and the way
    // around them is twice as long.
    if (options.avoidFerries) query.append('avoid', 'ferries');
    try {
      const res = await askTomTom(
        `https://api.tomtom.com/routing/1/calculateRoute/${stops}/json?${query}`,
        15_000,
      );
      if (!res.ok) {
        // Never the address: it carries the key.
        this.logger.warn(`TomTom route: HTTP ${res.status}`);
        return null;
      }
      const route = ((await res.json()) as TomTomAnswer).routes?.[0];
      if (!route) return null;
      const line = route.legs.flatMap((l) =>
        l.points.map((p): LatLng => [p.latitude, p.longitude]),
      );
      if (line.length < 2) return null;
      return {
        line: simplify(line, 1500),
        ...legOf(route.summary),
        legs: route.legs.map((l) => legOf(l.summary)),
      };
    } catch (e) {
      this.logger.warn(
        `TomTom route failed: ${e instanceof Error ? e.name : 'unknown'}`,
      );
      return null;
    }
  }
}
