/* eslint-disable @typescript-eslint/no-require-imports */
const EXT = 'chrome-extension://abcdefghijklmnopabcdefghijklmnop';

describe('cors-origin in production', () => {
  const env = process.env;
  let mod: typeof import('./cors-origin');

  beforeAll(() => {
    process.env = {
      ...env,
      NODE_ENV: 'production',
      FRONTEND_URL: 'https://web.test',
      LANDING_URL: '',
      CORS_PREVIEW_ORIGIN_RE: '',
      EXTENSION_ORIGINS: `${EXT}, https://not-an-extension.test`,
    };
    jest.isolateModules(() => {
      mod = require('./cors-origin') as typeof mod;
    });
  });
  afterAll(() => {
    process.env = env;
  });

  const passes = (origin: string | undefined) => {
    let ok = false;
    if (typeof mod.corsOrigin !== 'function') throw new Error('expected fn');
    mod.corsOrigin(origin, (err, allow) => (ok = !err && !!allow));
    return ok;
  };

  it('lets the listed extension through CORS, and nothing else new', () => {
    expect(passes(EXT)).toBe(true);
    expect(passes('https://web.test')).toBe(true);
    expect(passes(undefined)).toBe(true);
    expect(passes('chrome-extension://ponmlkjihgfedcbaponmlkjihgfedcba')).toBe(
      false,
    );
    expect(passes('https://not-an-extension.test')).toBe(false);
  });

  it('never lets the extension use the refresh cookie', () => {
    expect(mod.isAllowedOrigin(EXT)).toBe(false);
  });
});
