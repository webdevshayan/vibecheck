import type { RepoMeta } from '../checks/types';
import { runAllChecks } from '../checks';
import { computeReportCard } from '../report-card/engine';
import { getRepoMeta, getHeadSha, RepoAccessError, TarballTooLargeError } from '../github/client';
import { extractTarball, CorruptTarballError, DecompressionBombError, type ExtractedTree } from '../github/tarball';
import { parseRepoUrl } from '../github/guard';
import { getAppConfig } from '../config';
import type { ReviewErrorCode } from '../errors';
import {
  insertPendingReview,
  findCached,
  completeReview,
  failReview,
  updateReviewStatus,
  resetFailedReview,
  STALE_REVIEW_MS,
} from '../db/reviews';
import { ensureSchema } from '../db/client';
import { generateSlug } from '../slug';
import { summarizeFindings as summarize } from '../llm/summarize';
import { getTarballStream } from '../github/client';

/**
 * lib/review/pipeline.ts — docs/architecture.md §5.
 * split: submitReviewPipeline = fast path (guard → meta → cache → pending row),
 * executeReview = heavy path (tarball → checks → engine → LLM) run via
 * `after()` so /review/{id} renders immediately.
 */

export interface SubmitOutcome {
  ok: true;
  id: number;
  slug: string | null;
  cached: boolean;
  ctx: ReviewContext | null;
}

export type PipelineResult =
  | SubmitOutcome
  | { ok: false; code: ReviewErrorCode; detail?: string };

export interface ReviewContext {
  id: number;
  owner: string;
  name: string;
  sha: string;
  defaultBranch: string;
  meta: RepoMeta;
}

export class GithubTokenMissingError extends Error {
  constructor() {
    super('github_token_missing');
    this.name = 'GithubTokenMissingError';
  }
}

/** Stage budgets from docs/architecture.md §6 (total stays under the 60s hard ceiling). */
export interface ReviewBudgets {
  /** Tarball download + extraction (docs: ≤20s). */
  fetchMs: number;
  /** 9 deterministic checks (docs: ≤5s). */
  analyzeMs: number;
  /** LLM summarize (docs: ≤15s; the LLM client itself times out at 12s). */
  summarizeMs: number;
  /** Whole-pipeline backstop before the 60s function limit. */
  totalMs: number;
}

export const DEFAULT_BUDGETS: ReviewBudgets = {
  fetchMs: 20_000,
  analyzeMs: 5_000,
  summarizeMs: 15_000,
  totalMs: 55_000,
};

export class StageTimeoutError extends Error {
  constructor(public readonly stage: string) {
    super(`stage_timeout_${stage}`);
    this.name = 'StageTimeoutError';
  }
}

export async function submitReviewPipeline(rawUrl: string): Promise<PipelineResult> {
  // 1. parse + validate URL (the only place input is parsed — security.md §2)
  const guard = parseRepoUrl(rawUrl);
  if (!guard.ok) return { ok: false, code: guard.code };

  // Idempotent DDL on first DB access (data-model.md §5).
  await ensureSchema();

  const cfg = getAppConfig();
  try {
    // 3. metadata (404/private → same generic copy, no oracle)
    const meta = await getRepoMeta(guard.owner, guard.name);

    // Canonicalize owner/name from GitHub's own full_name so the cache key and
    // stored rows never depend on the URL's letter case (review 2026-12: two
    // users typing different casing of the same repo created duplicate rows and
    // duplicated LLM spend). Falls back to the guard values if the API payload
    // is malformed — charset revalidated by the guard itself.
    const canon = parseRepoUrl(`https://github.com/${meta.fullName}`);
    const owner = canon.ok ? canon.owner : guard.owner;
    const name = canon.ok ? canon.name : guard.name;

    // Fail fast on known-huge repos (docs/security.md §3) — no row, no download,
    // and no second API call for the head sha.
    if (meta.sizeKb * 1024 > cfg.tarballMaxBytes) {
      return { ok: false, code: 'repo_too_large' };
    }

    const headSha = await getHeadSha(owner, name, meta.defaultBranch);

    // 4. cache lookup (owner,name,sha) — succeeded rows ONLY (status='done').
    const cached = await findCached(owner, name, headSha);
    if (cached) {
      return { ok: true, id: cached.id, slug: cached.slug, cached: true, ctx: null };
    }

    // 5. insert pending row (+slug) so /review/{id} exists immediately.
    // On UNIQUE(owner,name,sha) conflict the caller adopts the existing row:
    //   - done   → treat as a cache hit (race with findCached)
    //   - failed or stale-non-terminal → cache MISS: reset in place (keep id/slug)
    //     and re-run the pipeline, so transient failures are always retryable
    //   - pending & fresh → coalesce: the in-flight run owns it; just poll
    const { row, adopted } = await insertPendingReview({
      repoUrl: guard.canonicalUrl,
      owner,
      name,
      sha: headSha,
      slug: generateSlug(),
    });

    const makeCtx = (): ReviewContext => ({
      id: row.id,
      owner,
      name,
      sha: headSha,
      defaultBranch: meta.defaultBranch,
      meta,
    });

    if (!adopted) {
      // Row we just created — we own the run.
      return { ok: true, id: row.id, slug: row.slug, cached: false, ctx: makeCtx() };
    }
    if (row.status === 'done') {
      return { ok: true, id: row.id, slug: row.slug, cached: true, ctx: null };
    }

    const isStale = row.status !== 'done' && Date.now() - row.createdAt > STALE_REVIEW_MS;
    if (row.status === 'failed' || isStale) {
      // Reset synchronously so /review/{id} never flashes the old failure.
      await resetFailedReview(row.id);
      return { ok: true, id: row.id, slug: row.slug, cached: false, ctx: makeCtx() };
    }

    // Fresh pending row from a concurrent submission — coalesce on it.
    return { ok: true, id: row.id, slug: row.slug, cached: false, ctx: null };
  } catch (err) {
    logPipelineError(`submit ${guard.owner}/${guard.name}`, err);
    if (err instanceof RepoAccessError) return { ok: false, code: 'repo_not_found' };
    if (err instanceof GithubTokenMissingError || (err instanceof Error && err.message === 'github_token_missing')) {
      return { ok: false, code: 'internal', detail: 'gh_token_missing' };
    }
    if (err instanceof Error && err.message === 'github_quota_exhausted') return { ok: false, code: 'github_quota' };
    // Never leak exception text to the client.
    return { ok: false, code: 'internal' };
  }
}

/** Server-side observability only — never surfaced in client responses. */
function logPipelineError(context: string, err: unknown): void {
  const detail = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
  console.error(`[vibecheck] pipeline error (${context}): ${detail.slice(0, 300)}`);
}

function rowErrorFor(err: unknown): string {
  if (err instanceof StageTimeoutError) return 'stage_timeout';
  if (err instanceof CorruptTarballError) return 'tarball_corrupt';
  if (err instanceof TarballTooLargeError) return 'tarball_too_large';
  if (err instanceof DecompressionBombError) return 'decompression_bomb';
  if (err instanceof RepoAccessError) return 'github_404';
  if (err instanceof Error && (err.message === 'github_quota_exhausted' || err.message === 'tarball_timeout')) {
    return err.message === 'tarball_timeout' ? 'stage_timeout' : 'github_quota';
  }
  return 'internal';
}

/**
 * Watchdog: race a stage promise against its budget. On overrun the deadline
 * callback aborts the underlying work (e.g. cancels the tarball stream) so a
 * silent stream can never hang the function past the duration limit, and the
 * review row is failed with `stage_timeout` instead of sticking forever.
 */
async function withStageDeadline<T>(
  work: Promise<T>,
  budgetMs: number,
  stage: string,
  onTimeout: () => void,
): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      onTimeout();
      reject(new StageTimeoutError(stage));
    }, Math.max(1, budgetMs));
  });
  // The abandoned work must never produce an unhandled rejection.
  work.catch(() => undefined);
  try {
    return await Promise.race([work, deadline]);
  } finally {
    clearTimeout(timer);
  }
}

/** Steps 6–10 (architecture.md §5). Runs after the action's response via after(). */
export async function executeReview(ctx: ReviewContext, budgets: ReviewBudgets = DEFAULT_BUDGETS): Promise<void> {
  const startedAt = Date.now();
  const cfg = getAppConfig();
  try {
    // 6. tarball → capped extraction, raced against the fetch budget so a hung
    // stream cannot outlive the function (docs/architecture.md §6: ≤20s).
    await updateReviewStatus(ctx.id, 'fetching');
    let cancelBody: (() => void) | null = null;
    const fetchStage = (async (): Promise<ExtractedTree> => {
      const tarball = await getTarballStream(ctx.owner, ctx.name, ctx.defaultBranch);
      cancelBody = () => {
        tarball.body.cancel().catch(() => undefined);
      };
      return extractTarball(tarball.body, {
        maxCompressedBytes: cfg.tarballMaxBytes,
        maxDecompressedBytes: 200 * 1024 * 1024,
        maxFiles: 50_000,
        maxTextBytes: 100 * 1024 * 1024,
        deadlineMs: budgets.fetchMs,
        onDeadline: () => cancelBody?.(),
        contentEncoding: tarball.contentEncoding,
      });
    })();
    const extracted = await withStageDeadline(fetchStage, budgets.fetchMs, 'fetching', () => cancelBody?.());

    // 7. checks (synchronous, docs budget ≤5s)
    await updateReviewStatus(ctx.id, 'analyzing');
    const analyzeDeadline = startedAt + budgets.fetchMs + budgets.analyzeMs;
    if (Date.now() > analyzeDeadline) throw new StageTimeoutError('analyzing');
    const findings = runAllChecks(extracted.tree, ctx.meta);

    // 8. pure engine
    const card = computeReportCard(findings);
    if (!card.grades) throw new Error('no_gradable_checks');
    if (Date.now() > analyzeDeadline) throw new StageTimeoutError('analyzing');

    // 9. LLM summarize — structured findings ONLY, output untrusted/validated.
    // On timeout/invalid output this is null and the card renders grades-only.
    const summarizeDeadline = analyzeDeadline + budgets.summarizeMs;
    if (Date.now() > summarizeDeadline) throw new StageTimeoutError('summarizing');
    await updateReviewStatus(ctx.id, 'summarizing');
    const llmSummary = await summarize(
      {
        repoName: ctx.meta.fullName,
        grades: {
          overall: card.grades.overall.score,
          security: card.grades.security.score,
          tests: card.grades.tests.score,
          docs: card.grades.docs.score,
          architecture: card.grades.architecture.score,
        },
        findings,
      },
      extracted.tree,
      // Both LLM attempts share the summarize stage budget (watchdog-checked).
      { deadlineMs: Math.max(1000, summarizeDeadline - Date.now()) },
    );
    if (Date.now() > summarizeDeadline) throw new StageTimeoutError('summarizing');

    // Whole-pipeline backstop (docs: 60s hard ceiling — persist before it).
    if (Date.now() > startedAt + budgets.totalMs) throw new StageTimeoutError('total');

    // 10. persist completion
    await completeReview(ctx.id, {
      grades: JSON.stringify(card.grades),
      findings: JSON.stringify(findings),
      llmSummary: llmSummary ? JSON.stringify(llmSummary) : null,
      durationMs: Date.now() - startedAt,
    });
  } catch (err) {
    logPipelineError(`review ${ctx.id} (${ctx.owner}/${ctx.name})`, err);
    await failReview(ctx.id, rowErrorFor(err)).catch((dbErr: unknown) => {
      console.error(`[vibecheck] review ${ctx.id}: failReview write failed: ${dbErr instanceof Error ? dbErr.message : String(dbErr)}`);
    });
  }
}
