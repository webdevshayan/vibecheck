import { createHash } from 'node:crypto';
import { getLibsqlClient } from './client';
import { getAppConfig } from '../config';

/**
 * lib/db/rate-limit.ts — 5 reviews/hour/IP, DB-backed fixed window with an
 * atomic single-statement upsert (docs/data-model.md §4, security.md §4).
 * Keys are salted IP hashes — no raw IPs are ever stored (security.md §6).
 */

export interface ConsumeResult {
  allowed: boolean;
  count: number;
  /** Minutes until the window resets (for the user-visible copy). */
  retryAfterMinutes: number;
  limit: number;
}

const HOUR_MS = 3_600_000;

/** Salted IP hash; prod rotates daily so the table is not a browsing-history DB. */
export function rateLimitKey(ip: string): string {
  const cfg = getAppConfig();
  const salt = cfg.isProduction ? `${cfg.rateLimitSalt}:${new Date().toISOString().slice(0, 10)}` : cfg.rateLimitSalt;
  return createHash('sha256').update(`${ip}:${salt}`).digest('hex');
}

/**
 * Atomic consume: INSERT ... ON CONFLICT DO UPDATE ... RETURNING count.
 * Safe under concurrency; consumed BEFORE any GitHub call and before the
 * cache-hit return (otherwise the cache becomes a rate-limit bypass).
 */
export async function consumeRateLimit(ip: string): Promise<ConsumeResult> {
  const cfg = getAppConfig();
  const limit = cfg.rateLimitPerHour;
  const key = rateLimitKey(ip);
  const windowStart = Math.floor(Date.now() / HOUR_MS) * HOUR_MS;

  const client = getLibsqlClient();
  const result = await client.execute({
    sql: `INSERT INTO rate_limits (key, window_start, count)
          VALUES (?, ?, 1)
          ON CONFLICT (key, window_start)
          DO UPDATE SET count = count + 1
          RETURNING count`,
    args: [key, windowStart],
  });
  const count = Number(result.rows[0]?.['count'] ?? 1);

  // Opportunistic cleanup (cheap; keeps the table tiny).
  if (count === 1) {
    await client
      .execute({ sql: 'DELETE FROM rate_limits WHERE window_start < ?', args: [Date.now() - 2 * HOUR_MS] })
      .catch(() => undefined);
  }

  return {
    allowed: count <= limit,
    count,
    retryAfterMinutes: Math.max(1, Math.ceil((windowStart + HOUR_MS - Date.now()) / 60_000)),
    limit,
  };
}

/**
 * In-memory semaphore: ≤3 concurrently running reviews per IP
 * (security.md §4 — prevents one IP forking 5 simultaneous 60s functions).
 */
const memoSem = globalThis as unknown as { __vibecheckRunning?: Map<string, number> };

function runningMap(): Map<string, number> {
  memoSem.__vibecheckRunning ??= new Map<string, number>();
  return memoSem.__vibecheckRunning;
}

export function tryAcquireSlot(key: string, max = 3): boolean {
  const map = runningMap();
  const current = map.get(key) ?? 0;
  if (current >= max) return false;
  map.set(key, current + 1);
  return true;
}

export function releaseSlot(key: string): void {
  const map = runningMap();
  const current = map.get(key) ?? 0;
  if (current <= 1) map.delete(key);
  else map.set(key, current - 1);
}

/**
 * IP extraction (security.md §4). Preference order:
 * 1. `x-vercel-forwarded-for` — set by Vercel's edge to the IP that connected
 *    directly to it; client-supplied copies are overwritten by the platform,
 *    so it cannot be spoofed (docs/security.md §4; survives even a proxy
 *    sitting in front of Vercel, where plain x-forwarded-for may be rewritten).
 * 2. `x-forwarded-for` — on Vercel the edge overwrites it with the real client
 *    IP ("we currently overwrite the X-Forwarded-For header ... to prevent IP
 *    spoofing"); off-platform (`next start`) Next.js injects the socket address
 *    when absent. First entry only (closest to the client that hit our edge).
 * 3. `x-real-ip` / `unknown` fallbacks.
 * The RFC 7239 `Forwarded:` header is deliberately NEVER read — it is purely
 * client-controlled in every environment this app runs in.
 */
export function ipFromHeaders(headers: Headers): string {
  const firstEntry = (value: string | null): string | null => {
    if (!value) return null;
    const first = value
      .split(',')
      .map((part) => part.trim())
      .find((part) => part.length > 0);
    return first ?? null;
  };
  return (
    firstEntry(headers.get('x-vercel-forwarded-for')) ??
    firstEntry(headers.get('x-forwarded-for')) ??
    (headers.get('x-real-ip')?.trim() || 'unknown')
  );
}
