import { NextResponse } from 'next/server';
import { getAppConfig } from '@/lib/config';
import { getCacheStats } from '@/lib/db/reviews';

export const dynamic = 'force-dynamic';

/**
 * /api/health (docs/api.md §3 + orchestrator contract):
 * { status, persistent, cacheHits, cacheMisses, degraded, ok, ts }.
 * Constant-cost, no DB call, no env dump. The hit/miss counters are
 * per-function-instance (reset on cold start) — good enough to expose a
 * cache-hit ratio trend without adding a stats table.
 */
export async function GET(): Promise<NextResponse> {
  const cfg = getAppConfig();
  const { cacheHits, cacheMisses } = getCacheStats();
  const degraded = cfg.degraded;
  return NextResponse.json({
    ok: true,
    ts: new Date().toISOString(),
    status: degraded ? 'degraded' : 'ok',
    persistent: cfg.persistent,
    degraded,
    cacheHits,
    cacheMisses,
  });
}
