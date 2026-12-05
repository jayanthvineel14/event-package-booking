import { AppConfig } from './app-config.js';

const required = {
  DATABASE_URL: 'postgres://localhost/db',
  TOKEN_SECRET: 'x'.repeat(32),
  MARKETING_PSEUDONYM_KEY: 'y'.repeat(32),
  SUPPLIER_BASE_URL: 'http://localhost:4010/airline',
  PSP_BASE_URL: 'http://localhost:4010/psp',
};

describe('AppConfig.fromEnv', () => {
  it('applies defaults', () => {
    const config = AppConfig.fromEnv(required);
    expect(config.holdTtlSeconds).toBe(600);
    expect(config.rules.adultAge).toBe(18);
    expect(config.pricing.roomTaxBps).toBe(1_200);
    expect(config.workersEnabled).toBe(true);
    expect(config.seedDemoData).toBe(false);
  });

  it('parses overrides', () => {
    const config = AppConfig.fromEnv({
      ...required,
      HOLD_TTL_SECONDS: '120',
      WORKERS_ENABLED: 'false',
      ROOM_TAX_BPS: '0',
    });
    expect(config.holdTtlSeconds).toBe(120);
    expect(config.workersEnabled).toBe(false);
    expect(config.pricing.roomTaxBps).toBe(0);
  });

  it('refuses weak secrets and missing settings with a readable message', () => {
    expect(() => AppConfig.fromEnv({ ...required, TOKEN_SECRET: 'short' })).toThrow(
      /TOKEN_SECRET must be at least 32/,
    );
    expect(() => AppConfig.fromEnv({ ...required, DATABASE_URL: undefined })).toThrow(
      /DATABASE_URL/,
    );
    expect(() => AppConfig.fromEnv({ ...required, HOLD_TTL_SECONDS: '5' })).toThrow(
      /HOLD_TTL_SECONDS/,
    );
  });
});
