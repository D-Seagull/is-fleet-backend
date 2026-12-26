import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { LatLng } from './geo';

export interface FoundAddress {
  label: string;
  at: LatLng;
}

interface TomTomAnswer {
  results?: {
    address?: { freeformAddress?: string; country?: string };
    position?: { lat: number; lon: number };
  }[];
}

/** Addresses to coordinates, from TomTom. */
@Injectable()
export class AddressSearchService {
  private readonly logger = new Logger(AddressSearchService.name);

  constructor(private config: ConfigService) {}

  /** The best matches; none without a key or when TomTom is down. */
  async find(text: string): Promise<FoundAddress[]> {
    const key = this.config.get<string>('TOMTOM_API_KEY');
    // "/" would end the query, encoded or not.
    const query = encodeURIComponent(text.replace(/[/\\]/g, ' ').trim());
    if (!key || !query) return [];
    try {
      const res = await fetch(
        `https://api.tomtom.com/search/2/geocode/${query}.json?limit=5&key=${key}`,
        { signal: AbortSignal.timeout(8000) },
      );
      if (!res.ok) {
        // Never the address: it carries the key.
        this.logger.warn(`TomTom geocode: HTTP ${res.status}`);
        return [];
      }
      const { results = [] } = (await res.json()) as TomTomAnswer;
      return results.flatMap(({ address, position }) =>
        position
          ? [
              {
                label: [address?.freeformAddress, address?.country]
                  .filter(Boolean)
                  .join(', '),
                at: [position.lat, position.lon] as LatLng,
              },
            ]
          : [],
      );
    } catch (e) {
      this.logger.warn(
        `TomTom geocode failed: ${e instanceof Error ? e.name : 'unknown'}`,
      );
      return [];
    }
  }
}
