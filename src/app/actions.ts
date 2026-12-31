'use server';

import { after } from 'next/server';
import { headers } from 'next/headers';
import { submitReviewPipeline, executeReview } from '@/lib/review/pipeline';
import { getReviewById, reconcileStale } from '@/lib/db/reviews';
import { ensureSchema } from '@/lib/db/client';
import { consumeRateLimit, ipFromHeaders, rateLimitKey, tryAcquireSlot, releaseSlot } from '@/lib/db/rate-limit';
import type { ReviewErrorCode } from '@/lib/errors';

export type SubmitResult =
  | { ok: true; id: number; slug: string | null; cached: boolean }
  | { ok: false; code: ReviewErrorCode; detail?: string };

export type ReviewStatusResult = { status: string } | null;

/**
 * submitReview (docs/api.md §2) — full pipeline per architecture.md §5.
 * Rate limit consumes BEFORE any GitHub call and before the cache-hit return
 * (security.md §4). The heavy work runs via after() so the island can navigate
 * to /review/{id} while grading continues server-side.
 */
export async function submitReview(rawUrl: string | FormData): Promise<SubmitResult> {
  const input = typeof rawUrl === 'string' ? rawUrl : String(rawUrl.get('url') ?? '');

  // Idempotent DDL FIRST: a direct action POST (no landing GET first) or a
  // recycled serverless /tmp DB would otherwise hit rate_limits before the
  // tables exist and surface as an unhandled 500 (review finding, 2026-12).
  await ensureSchema();

  // Abuse gates first — even cache hits cost a token (docs/security.md §4).
  const headerList = await headers();
  const ip = ipFromHeaders(headerList);
  const key = rateLimitKey(ip);
  const consume = await consumeRateLimit(ip);
  if (!consume.allowed) {
    return { ok: false, code: 'rate_limited', detail: String(consume.retryAfterMinutes) };
  }
  if (!tryAcquireSlot(key)) {
    return { ok: false, code: 'rate_limited', detail: '1' };
  }

  const outcome = await submitReviewPipeline(input);

  if (!outcome.ok) {
    releaseSlot(key);
    return { ok: false, code: outcome.code, detail: 'detail' in outcome ? outcome.detail : undefined };
  }

  if (outcome.ctx) {
    const ctx = outcome.ctx;
    after(async () => {
      try {
        await executeReview(ctx);
      } finally {
        releaseSlot(key);
      }
    });
    return { ok: true, id: outcome.id, slug: outcome.slug, cached: outcome.cached };
  }

  // Cache hit: no background work, release immediately.
  releaseSlot(key);
  return { ok: true, id: outcome.id, slug: outcome.slug, cached: outcome.cached };
}

/**
 * getReviewStatus (docs/api.md §2) — read-only poller, status column only.
 * Non-terminal rows older than 5 minutes are reconciled as failed here
 * (api.md §5: the read path reconciles stale rows — functionless env).
 */
export async function getReviewStatus(id: number): Promise<ReviewStatusResult> {
  if (!Number.isInteger(id) || id <= 0) return null;
  const row = await getReviewById(id);
  if (!row) return null;
  const reconciled = await reconcileStale(row);
  return { status: reconciled.status };
}
