'use server';

import type { ReviewErrorCode } from '@/lib/errors';

export type SubmitResult =
  | { ok: true; id: number; slug: string | null; cached: boolean }
  | { ok: false; code: ReviewErrorCode; detail?: string };

export type ReviewStatusResult = { status: string } | null;

/**
 * v0.1.0 stub action (release-plan.md): the landing form must not do anything
 * harmful before the heuristics engine lands. Every input is rejected as
 * invalid_url; the real pipeline replaces this in v0.2.0.
 *
 * Accepts a raw URL string (api.md §2 signature) or the FormData of a native
 * form submission (progressive enhancement / integration tests).
 */
export async function submitReview(rawUrl: string | FormData): Promise<SubmitResult> {
  const input = typeof rawUrl === 'string' ? rawUrl : String(rawUrl.get('url') ?? '');
  void input;
  return { ok: false, code: 'invalid_url' };
}

/** Read-only poller for /review/{id} (docs/api.md §2). Added in v0.2.0. */
export async function getReviewStatus(_id: number): Promise<ReviewStatusResult> {
  void _id;
  return null;
}
