import { z } from 'zod';

/**
 * Single source of truth for environment parsing (architecture.md §2).
 *
 * Never throws: a missing var degrades gracefully instead of crashing a
 * serverless runtime (see the orchestrator contract for /api/health).
 * Secrets are read server-side only and are never logged or serialized.
 */

const RawEnv = z.object({
  DATABASE_URL: z.string().min(1).optional(),
  DATABASE_AUTH_TOKEN: z.string().optional(),
  GH_TOKEN: z.string().min(1).optional(),
  GH_API_BASE: z.string().url().optional(),
  LLM_BASE_URL: z.string().url().optional(),
  LLM_API_KEY: z.string().min(1).optional(),
  LLM_MODEL: z.string().min(1).optional(),
  TARBALL_MAX_BYTES: z.coerce.number().int().positive().optional(),
  RATE_LIMIT_PER_HOUR: z.coerce.number().int().positive().optional(),
  RATE_LIMIT_SALT: z.string().min(1).optional(),
  SITE_URL: z.string().url().optional(),
});

export interface AppConfig {
  /** Resolved libsql URL: file: for dev/CI, libsql:// in production. */
  databaseUrl: string;
  databaseAuthToken: string | null;
  /** True when the DB survives process restarts (not the /tmp fallback). */
  persistent: boolean;
  /** True only when DATABASE_URL was absent in a serverless runtime. */
  degraded: boolean;
  ghToken: string | null;
  /** GitHub REST base. Overridable ONLY via server env (internal test hook); user input never reaches it. */
  ghApiBase: string;
  /** LLM config, or null when unset → reviews render grades-only cards. */
  llm: { baseUrl: string; apiKey: string; model: string } | null;
  tarballMaxBytes: number;
  rateLimitPerHour: number;
  rateLimitSalt: string;
  /** Public origin used for canonical URLs, OG images, robots.txt and sitemap.xml (SEO). */
  siteUrl: string;
  isProduction: boolean;
}

const DEFAULT_GH_API_BASE = 'https://api.github.com';
const DEFAULT_TARBALL_MAX_BYTES = 52_428_800; // 50MB
const DEFAULT_RATE_LIMIT_PER_HOUR = 5;
const DEFAULT_SITE_URL = 'https://vibecheck-lac-kappa.vercel.app';
const DEV_DB_URL = 'file:./data/vibecheck.db';
const FALLBACK_DB_URL = 'file:/tmp/vibecheck.db';

// Memoized across hot reloads (standard Next.js dev pattern).
const memo = globalThis as unknown as { __vibecheckConfig?: AppConfig };

function buildConfig(env: NodeJS.ProcessEnv): AppConfig {
  const raw = RawEnv.safeParse(env);
  const e = raw.success ? raw.data : {};
  const isVercel = Boolean(env.VERCEL);
  const isProduction = env.NODE_ENV === 'production' && isVercel;

  let databaseUrl: string;
  let degraded = false;
  let persistent = true;
  if (e.DATABASE_URL) {
    databaseUrl = e.DATABASE_URL;
  } else if (isVercel) {
    // Serverless runtime without a configured DB: degrade to a local file,
    // report degraded in /api/health, never crash.
    databaseUrl = FALLBACK_DB_URL;
    degraded = true;
    persistent = false;
  } else {
    // Documented dev/CI default (docs/data-model.md §5).
    databaseUrl = DEV_DB_URL;
  }

  const llm =
    e.LLM_BASE_URL && e.LLM_API_KEY && e.LLM_MODEL
      ? { baseUrl: e.LLM_BASE_URL.replace(/\/+$/, ''), apiKey: e.LLM_API_KEY, model: e.LLM_MODEL }
      : null;

  return {
    databaseUrl,
    databaseAuthToken: e.DATABASE_AUTH_TOKEN ?? null,
    persistent,
    degraded,
    ghToken: e.GH_TOKEN ?? null,
    ghApiBase: e.GH_API_BASE ?? DEFAULT_GH_API_BASE,
    llm,
    tarballMaxBytes: e.TARBALL_MAX_BYTES ?? DEFAULT_TARBALL_MAX_BYTES,
    rateLimitPerHour: e.RATE_LIMIT_PER_HOUR ?? DEFAULT_RATE_LIMIT_PER_HOUR,
    // security.md §6: prod rotates daily (see lib/db/rate-limit.ts); dev is fixed.
    rateLimitSalt: e.RATE_LIMIT_SALT ?? 'dev-fixed-salt',
    siteUrl: (e.SITE_URL ?? DEFAULT_SITE_URL).replace(/\/+$/, ''),
    isProduction,
  };
}

export function getAppConfig(): AppConfig {
  memo.__vibecheckConfig ??= buildConfig(process.env);
  return memo.__vibecheckConfig;
}

/** Test helper: drop the memoized config so the next call re-reads process.env. */
export function resetConfigCache(): void {
  delete memo.__vibecheckConfig;
}
