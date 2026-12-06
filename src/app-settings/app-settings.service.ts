import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from 'src/prisma/prisma.service';
import { AppSettingsGateway } from './app-settings.gateway';
import {
  DEFAULT_APP_SETTINGS,
  LOGO_THEMES,
  type LogoTheme,
  type PublicAppSettings,
} from './app-settings.types';

/** Every page load asks for these; cache so it isn't a DB hit each time. */
const CACHE_MS = 30_000;

/** The landing's revalidate call must never hang around for long. */
const LANDING_TIMEOUT_MS = 5_000;

@Injectable()
export class AppSettingsService {
  private readonly logger = new Logger(AppSettingsService.name);
  private cache: { value: PublicAppSettings; at: number } | null = null;

  constructor(
    private prisma: PrismaService,
    private gateway: AppSettingsGateway,
  ) {}

  async get(): Promise<PublicAppSettings> {
    if (this.cache && Date.now() - this.cache.at < CACHE_MS) {
      return this.cache.value;
    }
    const rows = await this.prisma.appSetting.findMany();
    const map = new Map(rows.map((r) => [r.key, r.value]));
    const logo = map.get('logoTheme');
    const value: PublicAppSettings = {
      logoTheme: LOGO_THEMES.includes(logo as LogoTheme)
        ? (logo as LogoTheme)
        : DEFAULT_APP_SETTINGS.logoTheme,
    };
    this.cache = { value, at: Date.now() };
    return value;
  }

  async update(patch: Partial<PublicAppSettings>): Promise<PublicAppSettings> {
    if (patch.logoTheme) {
      await this.prisma.appSetting.upsert({
        where: { key: 'logoTheme' },
        create: { key: 'logoTheme', value: patch.logoTheme },
        update: { value: patch.logoTheme },
      });
    }
    this.cache = null;
    const settings = await this.get();
    this.gateway.broadcast(settings);
    // Not awaited: the admin's PATCH doesn't wait on (or fail because of) the landing.
    void this.revalidateLanding();
    return settings;
  }

  /**
   * The marketing site renders the logo theme into static pages; ask it to re-render them now
   * instead of waiting for its 10-minute fallback. Off unless both env vars are set. Never throws.
   */
  async revalidateLanding(): Promise<void> {
    const url = process.env.LANDING_REVALIDATE_URL;
    const secret = process.env.LANDING_REVALIDATE_SECRET;
    if (!url || !secret) return;
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { Authorization: `Bearer ${secret}` },
        signal: AbortSignal.timeout(LANDING_TIMEOUT_MS),
      });
      if (!res.ok) {
        this.logger.warn(`Landing revalidate answered ${res.status}`);
      }
    } catch (err) {
      this.logger.warn(
        `Landing revalidate failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
}
