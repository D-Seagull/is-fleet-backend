import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { simplify, type LatLng } from './geo';

/** A European tractor with a semi-trailer at its legal limits (metres, kg, km/h). */
const TRUCK = {
  travelMode: 'truck',
  vehicleCommercial: 'true',
  vehicleHeight: '4.0',
  vehicleWidth: '2.55',
  vehicleLength: '16.5',
  vehicleWeight: '40000',
  vehicleAxleWeight: '11500',
  vehicleMaxSpeed: '85',
};

export interface TruckRoute {
  line: LatLng[];
  km: number;
  minutes: number;
}

interface TomTomAnswer {
  routes?: {
    summary: { lengthInMeters: number; travelTimeInSeconds: number };
    legs: { points: { latitude: number; longitude: number }[] }[];
  }[];
}

/** The road a truck would take, from TomTom (its older API: the Orbis one has no truck mode). */
@Injectable()
export class TruckRouteService {
  private readonly logger = new Logger(TruckRouteService.name);

  constructor(private config: ConfigService) {}

  /** null = no key, or TomTom has no route: the map shows a straight line. */
  async route(points: LatLng[]): Promise<TruckRoute | null> {
    const key = this.config.get<string>('TOMTOM_API_KEY');
    if (!key) return null;
    const stops = points.map((p) => p.join(',')).join(':');
    const query = new URLSearchParams({
      ...TRUCK,
      routeType: 'fastest',
      // The plan is for tomorrow: a jam of this minute only misleads.
      traffic: 'false',
      key,
    });
    try {
      const res = await fetch(
        `https://api.tomtom.com/routing/1/calculateRoute/${stops}/json?${query}`,
        { signal: AbortSignal.timeout(15_000) },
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
        km: Math.round(route.summary.lengthInMeters / 1000),
        minutes: Math.round(route.summary.travelTimeInSeconds / 60),
      };
    } catch (e) {
      this.logger.warn(
        `TomTom route failed: ${e instanceof Error ? e.name : 'unknown'}`,
      );
      return null;
    }
  }
}
