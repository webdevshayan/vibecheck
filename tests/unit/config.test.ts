import { afterEach, describe, expect, it } from 'vitest';
import { getAppConfig, resetConfigCache } from '../../src/lib/config';

function withEnv(env: Record<string, string | undefined>, fn: () => void): void {
  const saved: Record<string, string | undefined> = {};
  for (const key of Object.keys(env)) {
    saved[key] = process.env[key];
    if (env[key] === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = env[key];
    }
  }
  try {
    resetConfigCache();
    fn();
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
    resetConfigCache();
  }
}

describe('config', () => {
  afterEach(() => resetConfigCache());

  it('falls back to the documented dev/CI file DB when DATABASE_URL is absent outside Vercel', () => {
    withEnv({ DATABASE_URL: undefined, VERCEL: undefined }, () => {
      const cfg = getAppConfig();
      expect(cfg.databaseUrl).toBe('file:./data/vibecheck.db');
      expect(cfg.persistent).toBe(true);
      expect(cfg.degraded).toBe(false);
    });
  });

  it('degrades to /tmp and reports degraded in a serverless runtime without DATABASE_URL', () => {
    withEnv({ DATABASE_URL: undefined, VERCEL: '1' }, () => {
      const cfg = getAppConfig();
      expect(cfg.databaseUrl).toBe('file:/tmp/vibecheck.db');
      expect(cfg.persistent).toBe(false);
      expect(cfg.degraded).toBe(true);
    });
  });

  it('uses the configured DATABASE_URL when present', () => {
    withEnv({ DATABASE_URL: 'libsql://example.turso.io', DATABASE_AUTH_TOKEN: 'x' }, () => {
      const cfg = getAppConfig();
      expect(cfg.databaseUrl).toBe('libsql://example.turso.io');
      expect(cfg.databaseAuthToken).toBe('x');
      expect(cfg.degraded).toBe(false);
    });
  });

  it('never throws even when env vars are malformed', () => {
    withEnv({ TARBALL_MAX_BYTES: 'not-a-number', RATE_LIMIT_PER_HOUR: '-3' }, () => {
      const cfg = getAppConfig();
      expect(cfg.tarballMaxBytes).toBe(52_428_800);
      expect(cfg.rateLimitPerHour).toBe(5);
    });
  });

  it('LLM config is null unless all three vars are set, and LLM_BASE_URL loses its trailing slash', () => {
    withEnv({ LLM_BASE_URL: 'https://x.example/v1/', LLM_API_KEY: 'k', LLM_MODEL: 'm' }, () => {
      expect(getAppConfig().llm).toEqual({ baseUrl: 'https://x.example/v1', apiKey: 'k', model: 'm' });
    });
    withEnv({ LLM_BASE_URL: 'https://x.example/v1/', LLM_API_KEY: undefined, LLM_MODEL: undefined }, () => {
      expect(getAppConfig().llm).toBeNull();
    });
  });

  it('applies documented defaults for the tarball cap, rate limit and GH API base', () => {
    withEnv({}, () => {
      const cfg = getAppConfig();
      expect(cfg.tarballMaxBytes).toBe(52_428_800);
      expect(cfg.rateLimitPerHour).toBe(5);
      expect(cfg.ghApiBase).toBe('https://api.github.com');
      expect(cfg.ghToken).toBeNull();
    });
  });
});
