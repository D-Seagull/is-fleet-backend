import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { LatLng } from './geo';
import { HereQuotaService } from './here-quota.service';
import { EUROPE, plainCode, readPostcode, type Postcode } from './postcode';

export interface FoundAddress {
  label: string;
  at: LatLng;
}

/** HERE wants the three-letter codes. */
const ALPHA3: Record<string, string> = Object.fromEntries(
  (
    'PL:POL DE:DEU CZ:CZE NL:NLD BE:BEL AT:AUT LT:LTU FR:FRA GB:GBR IE:IRL ' +
    'LU:LUX CH:CHE IT:ITA ES:ESP PT:PRT DK:DNK SE:SWE NO:NOR FI:FIN EE:EST ' +
    'LV:LVA SK:SVK HU:HUN SI:SVN HR:HRV RO:ROU BG:BGR GR:GRC BA:BIH ME:MNE ' +
    'MK:MKD AL:ALB UA:UKR MD:MDA RS:SRB TR:TUR LI:LIE AD:AND MC:MCO SM:SMR'
  )
    .split(' ')
    .map((pair) => pair.split(':')),
);
const countries = (list: string[]) =>
  `countryCode:${list.map((c) => ALPHA3[c]).join(',')}`;
/** Where trucks go: the map's countries and the ones they cross. */
const AROUND = countries([...EUROPE, 'RS', 'TR', 'LI', 'AD', 'MC', 'SM']);

interface HereAnswer {
  items?: {
    title?: string;
    address?: { label?: string; postalCode?: string };
    position?: { lat: number; lng: number };
  }[];
}

/** Addresses to coordinates, from HERE. */
@Injectable()
export class AddressSearchService {
  private readonly logger = new Logger(AddressSearchService.name);

  constructor(
    private config: ConfigService,
    private quota: HereQuotaService,
  ) {}

  /** The best matches; none without a key or when HERE is down. */
  async find(text: string): Promise<FoundAddress[]> {
    const code = readPostcode(text);
    if (code) return this.byPostcode(code);
    // Without the countries "LE3 1UF Leicester" offers America and Brazil.
    return this.ask({ q: text, in: AROUND, limit: '5' });
  }

  /** The place a postcode names: one per country that has it. */
  private async byPostcode({
    code,
    country,
  }: Postcode): Promise<FoundAddress[]> {
    const wanted = plainCode(code);
    const found = await this.ask(
      {
        qq: `postalCode=${code}`,
        in: countries(country ? [country] : EUROPE),
        limit: country ? '1' : '20',
      },
      (c) => plainCode(c) === wanted,
    );
    // Half a British code ("CT17") or an unknown full one: its area will do,
    // but not "DE7 4", another town, for "DE74".
    if (found.length || !['GB', 'IE', 'NL', 'PT'].includes(country ?? ''))
      return found;
    const area = code.split(/[ -]/)[0];
    return this.ask(
      { q: area, in: countries([country!]), limit: '1' },
      (c) => c.toUpperCase().split(/[ -]/)[0] === area,
    );
  }

  private async ask(
    params: Record<string, string>,
    fits?: (postalCode: string) => boolean,
  ): Promise<FoundAddress[]> {
    const key = this.config.get<string>('HERE_API_KEY');
    if (!key || !(await this.quota.take('here-search'))) return [];
    const query = new URLSearchParams({ ...params, lang: 'en', apiKey: key });
    try {
      const res = await fetch(
        `https://geocode.search.hereapi.com/v1/geocode?${query.toString()}`,
        { signal: AbortSignal.timeout(8000) },
      );
      if (!res.ok) {
        // Never the address: it carries the key.
        this.logger.warn(`HERE geocode: HTTP ${res.status}`);
        return [];
      }
      const { items = [] } = (await res.json()) as HereAnswer;
      return items.flatMap(({ title, address, position }) => {
        if (!position || (fits && !fits(address?.postalCode ?? ''))) return [];
        return [
          {
            label: address?.label ?? title ?? '',
            at: [position.lat, position.lng] as LatLng,
          },
        ];
      });
    } catch (e) {
      this.logger.warn(
        `HERE geocode failed: ${e instanceof Error ? e.name : 'unknown'}`,
      );
      return [];
    }
  }
}
