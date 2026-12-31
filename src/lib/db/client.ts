import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { createClient, type Client } from '@libsql/client';
import { drizzle, type LibSQLDatabase } from 'drizzle-orm/libsql';
import { getAppConfig } from '../config';
import * as schema from './schema';

export type Db = LibSQLDatabase<typeof schema>;

const memo = globalThis as unknown as { __vibecheckDb?: { client: Client; db: Db } };

function getBundle(): { client: Client; db: Db } {
  if (!memo.__vibecheckDb) {
    const cfg = getAppConfig();
    if (cfg.databaseUrl.startsWith('file:')) {
      // Create the parent directory for file: DBs (e.g. ./data on first dev run).
      const filePath = cfg.databaseUrl.slice('file:'.length);
      if (filePath && filePath !== ':memory:' && !filePath.startsWith(':memory:')) {
        try {
          mkdirSync(dirname(filePath), { recursive: true });
        } catch {
          // Best effort — the client will surface a clearer error if it matters.
        }
      }
    }
    const client = createClient({
      url: cfg.databaseUrl,
      authToken: cfg.databaseUrl.startsWith('libsql://') ? (cfg.databaseAuthToken ?? undefined) : undefined,
    });
    memo.__vibecheckDb = { client, db: drizzle(client, { schema }) };
  }
  return memo.__vibecheckDb;
}

export function getDb(): Db {
  return getBundle().db;
}

export function getLibsqlClient(): Client {
  return getBundle().client;
}

/**
 * Idempotent DDL matching drizzle/0000_* exactly (docs/data-model.md §2/§4/§5).
 * Applied on first DB access so deploys and degraded /tmp runtimes always have
 * the two tables; committed drizzle migrations remain the record of truth.
 */
const SCHEMA_SQL = [
  `CREATE TABLE IF NOT EXISTS reviews (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    repo_url TEXT NOT NULL,
    owner TEXT NOT NULL,
    name TEXT NOT NULL,
    sha TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    grades TEXT,
    findings TEXT,
    llm_summary TEXT,
    error TEXT,
    created_at INTEGER NOT NULL,
    duration_ms INTEGER,
    slug TEXT
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS reviews_owner_name_sha_uq ON reviews (owner, name, sha)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS reviews_slug_uq ON reviews (slug)`,
  `CREATE INDEX IF NOT EXISTS reviews_created_idx ON reviews (created_at)`,
  `CREATE TABLE IF NOT EXISTS rate_limits (
    key TEXT NOT NULL,
    window_start INTEGER NOT NULL,
    count INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (key, window_start)
  )`,
  `CREATE INDEX IF NOT EXISTS rate_limits_window_idx ON rate_limits (window_start)`,
];

const memoSchema = globalThis as unknown as { __vibecheckSchemaReady?: Promise<void> };

export function ensureSchema(): Promise<void> {
  memoSchema.__vibecheckSchemaReady ??= (async () => {
    const client = getLibsqlClient();
    const cfg = getAppConfig();
    // Local file DBs: WAL + busy timeout so concurrent writers (the after()
    // pipeline) and readers never hard-fail with SQLITE_BUSY under contention.
    // Remote libsql:// manages this server-side; pragmas stay local-only.
    if (cfg.databaseUrl.startsWith('file:')) {
      await client.execute('PRAGMA busy_timeout = 5000').catch(() => undefined);
      await client.execute('PRAGMA journal_mode = WAL').catch(() => undefined);
    }
    await client.batch(SCHEMA_SQL.map((sql) => ({ sql, args: [] })), 'write');
  })();
  return memoSchema.__vibecheckSchemaReady;
}

/** Test helper: reset memoized client/schema so a new DATABASE_URL takes effect. */
export function resetDbCache(): void {
  memo.__vibecheckDb = undefined;
  memoSchema.__vibecheckSchemaReady = undefined;
}
