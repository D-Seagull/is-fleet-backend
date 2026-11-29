import { Injectable } from '@nestjs/common';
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

@Injectable()
export class AppSettingsService {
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
    return settings;
  }
}
