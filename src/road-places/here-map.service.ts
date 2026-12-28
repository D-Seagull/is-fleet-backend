import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { HereQuotaService } from './here-quota.service';

const MAP = 'https://maps.hereapi.com/v3/base/mc';
const TRAFFIC = 'https://traffic.maps.hereapi.com/v3/flow/mc';
const MAX_ZOOM = 20;
/** How long an answer to "is HERE working" holds. */
const CHECK_MS = 5 * 60_000;

/** HERE's own looks. The satellite has roads and names on it, the photo hasn't. */
const STYLES = {
  normal: { style: 'explore.day', format: 'png8' },
  truck: { style: 'logistics.day', format: 'png8' },
  terrain: { style: 'topo.day', format: 'png8' },
  night: { style: 'logistics.night', format: 'png8' },
  satellite: { style: 'explore.satellite.day', format: 'jpeg' },
  photo: { style: 'satellite.day', format: 'jpeg' },
  /** Only the jams, to lay over any of the others. */
  traffic: { style: null, format: 'png8' },
} as const;
/** Weight, height and other truck signs. */
const SIGNS = 'vehicle_restrictions:active_and_inactive';
/** HERE says a minute, but each refresh is paid for. */
const TRAFFIC_CACHE = 'private, max-age=300';

export type HereLayer = keyof typeof STYLES;

export const isHereLayer = (layer: string): layer is HereLayer =>
  Object.hasOwn(STYLES, layer);

export interface TileOptions {
  /** Twice the pixels, for dense screens. */
  sharp?: boolean;
  signs?: boolean;
}

/** HERE map pictures, through us so the key stays here. The site has a free map in reserve. */
@Injectable()
export class HereMapService {
  private readonly logger = new Logger(HereMapService.name);
  private checkedAt = 0;
  private works = true;

  constructor(
    private config: ConfigService,
    private quota: HereQuotaService,
  ) {}

  /**
   * Whether the map may use HERE. Nobody waits for the check: the answer is
   * the last one known, and a map whose pictures fail turns to the free one.
   */
  available(): boolean {
    if (!this.config.get<string>('HERE_API_KEY')) return false;
    if (Date.now() - this.checkedAt > CHECK_MS) {
      this.checkedAt = Date.now();
      void this.load('truck', 0, 0, 0, {}, 4_000).then((t) => {
        this.works = !!t;
      });
    }
    return this.works;
  }

  async tile(
    layer: HereLayer,
    z: number,
    x: number,
    y: number,
    options: TileOptions = {},
  ) {
    const side = 2 ** z;
    if (z < 0 || z > MAX_ZOOM || x < 0 || y < 0 || x >= side || y >= side)
      throw new NotFoundException('errors.notFound');
    const tile = await this.load(layer, z, x, y, options, 10_000);
    if (tile) return tile;
    throw new NotFoundException('errors.notFound');
  }

  private async load(
    layer: HereLayer,
    z: number,
    x: number,
    y: number,
    { sharp, signs }: TileOptions,
    timeout: number,
  ) {
    const traffic = layer === 'traffic';
    const key = this.config.get<string>('HERE_API_KEY');
    if (!key || !(await this.quota.take(traffic ? 'here-traffic' : 'here')))
      return null;
    const { style, format } = STYLES[layer];
    const query = new URLSearchParams({
      size: '512',
      ...(style && { style, lang: 'en', scale: sharp ? '2' : '1' }),
      ...(style && signs && { features: SIGNS }),
      apiKey: key,
    });
    let status: number | string = 'no answer';
    try {
      const res = await fetch(
        `${traffic ? TRAFFIC : MAP}/${z}/${x}/${y}/${format}?${query.toString()}`,
        { signal: AbortSignal.timeout(timeout) },
      );
      if (res.ok) {
        return {
          image: Buffer.from(await res.arrayBuffer()),
          type: res.headers.get('content-type') ?? `image/${format}`,
          cache: traffic
            ? TRAFFIC_CACHE
            : (res.headers.get('cache-control') ?? 'private, max-age=86400'),
        };
      }
      status = res.status;
    } catch {
      // Reported below, without the address: it carries the key.
    }
    this.logger.warn(`HERE ${layer} tile: ${status}`);
    return null;
  }
}
