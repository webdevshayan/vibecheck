'use server';

import { after } from 'next/server';
import { submitReviewPipeline, executeReview } from '@/lib/review/pipeline';
import { getReviewById, reconcileStale } from '@/lib/db/reviews';
import type { ReviewErrorCode } from '@/lib/errors';

export type SubmitResult =
  | { ok: true; id: number; slug: string | null; cached: boolean }
  | { ok: false; code: ReviewErrorCode; detail?: string };

export type ReviewStatusResult = { status: string } | null;

/**
 * submitReview (docs/api.md §2) — full pipeline per architecture.md §5.
 * Accepts a raw URL string or the FormData of a native form submission.
 * The heavy work runs via after() so the island can navigate to /review/{id}
 * while grading continues server-side.
 */
export async function submitReview(rawUrl: string | FormData): Promise<SubmitResult> {
  const input = typeof rawUrl === 'string' ? rawUrl : String(rawUrl.get('url') ?? '');
  const outcome = await submitReviewPipeline(input);

  if (!outcome.ok) {
    return { ok: false, code: outcome.code, detail: 'detail' in outcome ? outcome.detail : undefined };
  }

  if (outcome.ctx) {
    const ctx = outcome.ctx;
    after(async () => {
      await executeReview(ctx);
    });
  }

  return { ok: true, id: outcome.id, slug: outcome.slug, cached: outcome.cached };
}

/**
 * getReviewStatus (docs/api.md §2) — read-only poller, status column only.
 * Non-terminal rows older than 5 minutes are reconciled as failed here.
 */
export async function getReviewStatus(id: number): Promise<ReviewStatusResult> {
  if (!Number.isInteger(id) || id <= 0) return null;
  const row = await getReviewById(id);
  if (!row) return null;
  const reconciled = await reconcileStale(row);
  return { status: reconciled.status };
}
