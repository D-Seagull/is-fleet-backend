/** Which wordmark/favicon set the clients show. */
export const LOGO_THEMES = ['standard', 'christmas'] as const;
export type LogoTheme = (typeof LOGO_THEMES)[number];

/** What GET /app-settings returns. Public: never add anything sensitive. */
export interface PublicAppSettings {
  logoTheme: LogoTheme;
}

export const DEFAULT_APP_SETTINGS: PublicAppSettings = {
  logoTheme: 'standard',
};
