import { and, desc, eq, lt } from 'drizzle-orm';
import { getDb } from './client';
import { reviews, type ReviewRow, type ReviewStatus } from './schema';

/**
 * lib/db/reviews.ts — the reviews table access layer (docs/data-model.md §2).
 * Cache is implicit: UNIQUE(owner, name, sha) + status='done' lookup.
 */

const memoStats = globalThis as unknown as { __vibecheckCacheStats?: { cacheHits: number; cacheMisses: number } };

export function getCacheStats(): { cacheHits: number; cacheMisses: number } {
  memoStats.__vibecheckCacheStats ??= { cacheHits: 0, cacheMisses: 0 };
  return memoStats.__vibecheckCacheStats;
}

/** Test helper. */
export function resetCacheStats(): void {
  memoStats.__vibecheckCacheStats = { cacheHits: 0, cacheMisses: 0 };
}

export async function findCached(owner: string, name: string, sha: string): Promise<ReviewRow | null> {
  const db = getDb();
  const rows = await db
    .select()
    .from(reviews)
    .where(and(eq(reviews.owner, owner), eq(reviews.name, name), eq(reviews.sha, sha), eq(reviews.status, 'done')))
    .orderBy(desc(reviews.id))
    .limit(1);
  const stats = getCacheStats();
  if (rows[0]) stats.cacheHits += 1;
  else stats.cacheMisses += 1;
  return rows[0] ?? null;
}

/**
 * Insert a pending review with its slug; on UNIQUE(owner,name,sha) conflict the
 * caller adopts the existing row (request coalescing, data-model.md §2).
 */
export async function insertPendingReview(input: {
  repoUrl: string;
  owner: string;
  name: string;
  sha: string;
  slug: string;
}): Promise<{ row: ReviewRow; adopted: boolean }> {
  const db = getDb();
  const inserted = await db
    .insert(reviews)
    .values({
      repoUrl: input.repoUrl,
      owner: input.owner,
      name: input.name,
      sha: input.sha,
      status: 'pending',
      slug: input.slug,
    })
    .onConflictDoNothing({ target: [reviews.owner, reviews.name, reviews.sha] })
    .returning({ id: reviews.id, slug: reviews.slug });

  const first = inserted[0];
  if (first) {
    const rows = await db.select().from(reviews).where(eq(reviews.id, first.id)).limit(1);
    const row = rows[0];
    if (row) return { row, adopted: false };
    throw new Error('review_insert_lost');
  }
  // Lost the race: adopt the winner's row.
  const existing = await db
    .select()
    .from(reviews)
    .where(and(eq(reviews.owner, input.owner), eq(reviews.name, input.name), eq(reviews.sha, input.sha)))
    .limit(1);
  const row = existing[0];
  if (!row) throw new Error('review_conflict_missing');
  return { row, adopted: true };
}

export async function getReviewById(id: number): Promise<ReviewRow | null> {
  if (!Number.isInteger(id) || id <= 0) return null;
  const rows = await getDb().select().from(reviews).where(eq(reviews.id, id)).limit(1);
  return rows[0] ?? null;
}

export async function getReviewBySlug(slug: string): Promise<ReviewRow | null> {
  const rows = await getDb().select().from(reviews).where(eq(reviews.slug, slug)).limit(1);
  return rows[0] ?? null;
}

export async function updateReviewStatus(id: number, status: ReviewStatus): Promise<void> {
  await getDb().update(reviews).set({ status }).where(eq(reviews.id, id));
}

export async function completeReview(
  id: number,
  patch: { grades: string; findings: string; llmSummary: string | null; durationMs: number },
): Promise<void> {
  await getDb()
    .update(reviews)
    .set({ status: 'done', grades: patch.grades, findings: patch.findings, llmSummary: patch.llmSummary, error: null, durationMs: patch.durationMs })
    .where(eq(reviews.id, id));
}

export async function failReview(id: number, error: string): Promise<void> {
  await getDb().update(reviews).set({ status: 'failed', error }).where(eq(reviews.id, id));
}

/**
 * Prepare a failed (or stale non-terminal) row for a re-run: keep id and slug
 * (slugs are immutable — data-model.md §3), clear all completion fields and
 * bump createdAt so the stale-row reconciler grants the retry a fresh window.
 */
export async function resetFailedReview(id: number, now: number = Date.now()): Promise<void> {
  await getDb()
    .update(reviews)
    .set({ status: 'pending', error: null, grades: null, findings: null, llmSummary: null, durationMs: null, createdAt: now })
    .where(eq(reviews.id, id));
}

export async function listRecentDone(limit: number): Promise<ReviewRow[]> {
  return getDb()
    .select()
    .from(reviews)
    .where(eq(reviews.status, 'done'))
    .orderBy(desc(reviews.createdAt))
    .limit(limit);
}

/** Rows stuck non-terminal for >5 minutes are failed by the read path (api.md §5). */
export const STALE_REVIEW_MS = 5 * 60 * 1000;

/** Lazy sweep: reconcile stale rows, return the (possibly updated) row. */
export async function reconcileStale(row: ReviewRow, now: number = Date.now()): Promise<ReviewRow> {
  const terminal = row.status === 'done' || row.status === 'failed';
  if (terminal) return row;
  if (now - row.createdAt < STALE_REVIEW_MS) return row;
  await failReview(row.id, 'stale_timeout');
  return { ...row, status: 'failed', error: 'stale_timeout' };
}

/** audit helper (release-plan v0.4): rows whose error string violates the taxonomy. */
export async function listBadErrorRows(allowed: readonly string[]): Promise<ReviewRow[]> {
  const rows = await getDb()
    .select()
    .from(reviews)
    .where(and(eq(reviews.status, 'failed'), lt(reviews.createdAt, Date.now())));
  return rows.filter((r) => r.error !== null && !allowed.includes(r.error));
}
