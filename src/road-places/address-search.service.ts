import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { LatLng } from './geo';
import { EUROPE, plainCode, readPostcode, type Postcode } from './postcode';
import { askTomTom } from './tomtom';

export interface FoundAddress {
  label: string;
  at: LatLng;
}

/** Where trucks go: the map's countries and the ones they cross. */
const AROUND = [...EUROPE, 'RS', 'TR', 'LI', 'AD', 'MC', 'SM'].join(',');

interface TomTomAnswer {
  results?: {
    address?: {
      freeformAddress?: string;
      country?: string;
      postalCode?: string;
      extendedPostalCode?: string;
    };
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
    const code = readPostcode(text);
    if (code) return this.byPostcode(code);
    // Without the countries "LE3 1UF Leicester" offers America and Brazil.
    return this.ask(text, `limit=5&countrySet=${AROUND}`);
  }

  /** The place a postcode names: one per country that has it. */
  private byPostcode({ code, country }: Postcode): Promise<FoundAddress[]> {
    const wanted = plainCode(code);
    // TomTom knows British, Dutch and Portuguese codes in full only by street,
    // so the area they start with will do. Elsewhere it must be the same code:
    // an unknown one comes back as its neighbours.
    const area = ['GB', 'IE', 'NL', 'PT'].includes(country ?? '');
    return this.ask(
      code,
      country
        ? `limit=1&countrySet=${country}`
        : `limit=10&entityTypeSet=PostalCodeArea&countrySet=${EUROPE.join(',')}`,
      (codes) =>
        codes.some((c) => c === wanted || (area && wanted.startsWith(c))),
    );
  }

  private async ask(
    text: string,
    params: string,
    fits?: (codes: string[]) => boolean,
  ): Promise<FoundAddress[]> {
    const key = this.config.get<string>('TOMTOM_API_KEY');
    // The flat of "Graniczna 8/2" leads TomTom to a street in Turkey; any
    // other "/" would end the query, encoded or not.
    const query = encodeURIComponent(
      text
        .replace(/(\d[a-z]?)\s*\/\s*\d+[a-z]?/gi, '$1')
        .replace(/[/\\]/g, ' ')
        .trim(),
    );
    if (!key || !query) return [];
    try {
      const res = await askTomTom(
        `https://api.tomtom.com/search/2/geocode/${query}.json?${params}&key=${key}`,
        8000,
      );
      if (!res.ok) {
        // Never the address: it carries the key.
        this.logger.warn(`TomTom geocode: HTTP ${res.status}`);
        return [];
      }
      const { results = [] } = (await res.json()) as TomTomAnswer;
      return results.flatMap(({ address, position }) => {
        const codes =
          `${address?.extendedPostalCode ?? ''},${address?.postalCode ?? ''}`
            .split(',')
            .map(plainCode)
            .filter(Boolean);
        if (!position || (fits && !fits(codes))) return [];
        return [
          {
            label: [address?.freeformAddress, address?.country]
              .filter(Boolean)
              .join(', '),
            at: [position.lat, position.lon] as LatLng,
          },
        ];
      });
    } catch (e) {
      this.logger.warn(
        `TomTom geocode failed: ${e instanceof Error ? e.name : 'unknown'}`,
      );
      return [];
    }
  }
}
