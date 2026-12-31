import type { RepoMeta } from '../checks/types';
import { runAllChecks } from '../checks';
import { computeReportCard } from '../report-card/engine';
import { getRepoMeta, getHeadSha, RepoAccessError, TarballTooLargeError } from '../github/client';
import { extractTarball, DecompressionBombError, type ExtractedTree } from '../github/tarball';
import { parseRepoUrl } from '../github/guard';
import { getAppConfig } from '../config';
import type { ReviewErrorCode } from '../errors';
import { insertPendingReview, findCached, completeReview, failReview, updateReviewStatus } from '../db/reviews';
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

    // Fail fast on known-huge repos (docs/security.md §3) — no row, no download,
    // and no second API call for the head sha.
    if (meta.sizeKb * 1024 > cfg.tarballMaxBytes) {
      return { ok: false, code: 'repo_too_large' };
    }

    const headSha = await getHeadSha(guard.owner, guard.name, meta.defaultBranch);

    // 4. cache lookup (owner,name,sha)
    const cached = await findCached(guard.owner, guard.name, headSha);
    if (cached) {
      return { ok: true, id: cached.id, slug: cached.slug, cached: true, ctx: null };
    }

    // 5. insert pending row (+slug) so /review/{id} exists immediately
    const { row, adopted } = await insertPendingReview({
      repoUrl: guard.canonicalUrl,
      owner: guard.owner,
      name: guard.name,
      sha: headSha,
      slug: generateSlug(),
    });
    void adopted;

    return {
      ok: true,
      id: row.id,
      slug: row.slug,
      cached: false,
      ctx: { id: row.id, owner: guard.owner, name: guard.name, sha: headSha, defaultBranch: meta.defaultBranch, meta },
    };
  } catch (err) {
    if (err instanceof RepoAccessError) return { ok: false, code: 'repo_not_found' };
    if (err instanceof GithubTokenMissingError || (err instanceof Error && err.message === 'github_token_missing')) {
      return { ok: false, code: 'internal', detail: 'gh_token_missing' };
    }
    if (err instanceof Error && err.message === 'github_quota_exhausted') return { ok: false, code: 'github_quota' };
    // Never leak exception text to the client.
    return { ok: false, code: 'internal' };
  }
}

function rowErrorFor(err: unknown): string {
  if (err instanceof TarballTooLargeError) return 'tarball_too_large';
  if (err instanceof DecompressionBombError) return 'decompression_bomb';
  if (err instanceof RepoAccessError) return 'github_404';
  if (err instanceof Error && err.message === 'github_quota_exhausted') return 'github_quota';
  return 'internal';
}

/** Steps 6–10 (architecture.md §5). Runs after the action's response via after(). */
export async function executeReview(ctx: ReviewContext): Promise<void> {
  const startedAt = Date.now();
  const cfg = getAppConfig();
  try {
    // 6. tarball → capped extraction
    await updateReviewStatus(ctx.id, 'fetching');
    const tarball = await getTarballStream(ctx.owner, ctx.name, ctx.defaultBranch);
    const extracted: ExtractedTree = await extractTarball(tarball.body, {
      maxCompressedBytes: cfg.tarballMaxBytes,
      maxDecompressedBytes: 200 * 1024 * 1024,
      maxFiles: 50_000,
      maxTextBytes: 100 * 1024 * 1024,
    });

    // 7. checks (synchronous, <5s budget)
    await updateReviewStatus(ctx.id, 'analyzing');
    const findings = runAllChecks(extracted.tree, ctx.meta);

    // 8. pure engine
    const card = computeReportCard(findings);
    if (!card.grades) throw new Error('no_gradable_checks');

    // 9. LLM summarize — structured findings ONLY, output untrusted/validated.
    // On timeout/invalid output this is null and the card renders grades-only.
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
    );

    // 10. persist completion
    await completeReview(ctx.id, {
      grades: JSON.stringify(card.grades),
      findings: JSON.stringify(findings),
      llmSummary: llmSummary ? JSON.stringify(llmSummary) : null,
      durationMs: Date.now() - startedAt,
    });
  } catch (err) {
    await failReview(ctx.id, rowErrorFor(err)).catch(() => undefined);
  }
}
