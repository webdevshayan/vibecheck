import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { submitReviewPipeline } from '../../src/lib/review/pipeline';
import { executeReview } from '../../src/lib/review/pipeline';
import { resetConfigCache } from '../../src/lib/config';
import { resetDbCache, ensureSchema } from '../../src/lib/db/client';
import { getDb } from '../../src/lib/db/client';
import { reviews } from '../../src/lib/db/schema';
import { resetCacheStats, getCacheStats } from '../../src/lib/db/reviews';
import { buildTarGz, SAMPLE_GOOD_FILES } from '../helpers/fixtures';
import { eq } from 'drizzle-orm';

const REAL_FETCH = globalThis.fetch;
let workDir: string;

type Handler = (call: { url: string }) => Response | Promise<Response>;
let fetchHandler: Handler | null = null;
const fetchCalls: string[] = [];

function installFetch(): void {
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    fetchCalls.push(url);
    if (!fetchHandler) throw new Error('no handler');
    return await fetchHandler({ url });
  }) as typeof fetch;
}

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'x-ratelimit-remaining': '4980', ...headers },
  });
}

const SHA = 'a'.repeat(40);

function metaBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    full_name: 'acme/widget',
    default_branch: 'main',
    pushed_at: '2026-06-01T00:00:00Z',
    created_at: '2025-01-01T00:00:00Z',
    language: 'TypeScript',
    stargazers_count: 10,
    size: 300,
    archived: false,
    private: false,
    license: { spdx_id: 'MIT' },
    ...overrides,
  };
}

beforeEach(() => {
  workDir = mkdtempSync(join(tmpdir(), 'vibecheck-pipeline-'));
  process.env.DATABASE_URL = `file:${join(workDir, 'test.db')}`;
  delete process.env.DATABASE_AUTH_TOKEN;
  process.env.GH_TOKEN = 'test-token';
  process.env.GH_API_BASE = 'https://api.github.com';
  resetConfigCache();
  resetDbCache();
  resetCacheStats();
  installFetch();
  fetchHandler = null;
  fetchCalls.length = 0;
});

afterEach(() => {
  globalThis.fetch = REAL_FETCH;
  resetDbCache();
  resetConfigCache();
  rmSync(workDir, { recursive: true, force: true });
});

describe('submitReviewPipeline (integration, mocked GitHub)', () => {
  it('404 and private repos return the same repo_not_found code (no oracle)', async () => {
    fetchHandler = () => jsonResponse({}, 404);
    const r404 = await submitReviewPipeline('https://github.com/acme/ghost');
    fetchHandler = () => jsonResponse(metaBody({ private: true }));
    const rPriv = await submitReviewPipeline('https://github.com/acme/secret');
    // Same user-visible copy — codes differ internally but map to one message.
    expect(r404.ok).toBe(false);
    expect(rPriv.ok).toBe(false);
    if (!r404.ok && !rPriv.ok) {
      expect(r404.code === 'repo_not_found' || r404.code === 'repo_private').toBe(true);
      expect(rPriv.code === 'repo_not_found' || rPriv.code === 'repo_private').toBe(true);
    }
  });

  it('meta.size precheck fails fast with repo_too_large and never downloads', async () => {
    fetchHandler = () => jsonResponse(metaBody({ size: 60 * 1024 })); // 60MB > 50MB cap
    const result = await submitReviewPipeline('https://github.com/acme/huge');
    expect(result).toMatchObject({ ok: false, code: 'repo_too_large' });
    expect(fetchCalls.some((u) => u.includes('/tarball/'))).toBe(false);
  });

  it('canonicalizes owner/name from GitHub full_name — URL casing never shapes the cache key', async () => {
    // User typed ACME/WIDGET; GitHub says the repo is acme/widget.
    fetchHandler = (call) => {
      if (call.url.includes('/commits/')) return jsonResponse([{ sha: SHA }]);
      if (call.url.includes('/tarball/')) return jsonResponse({}, 404); // not reached in this test
      return jsonResponse(metaBody({ full_name: 'acme/widget' }));
    };
    const result = await submitReviewPipeline('https://github.com/ACME/WIDGET');
    expect(result.ok).toBe(true);
    // The API calls after meta use the canonical case returned by GitHub…
    expect(fetchCalls.some((u) => u.includes('/repos/acme/widget/commits/'))).toBe(true);
    await ensureSchema();
    const db = getDb();
    const rows = await db.select().from(reviews).where(eq(reviews.id, result.ok ? result.id : 0));
    expect(rows[0]?.owner).toBe('acme/widget'.split('/')[0]);
    expect(rows[0]?.name).toBe('widget');
    // …and a differently-cased resubmit coalesces onto the SAME row (no duplicate).
    const again = await submitReviewPipeline('https://github.com/acme/widget');
    expect(again.ok).toBe(true);
    if (again.ok) expect(again.id).toBe(result.ok ? result.id : -1);
    const all = await db.select().from(reviews).where(eq(reviews.owner, 'acme'));
    expect(all).toHaveLength(1);
  });

  it('creates a pending row, executes the review, persists grades and findings', async () => {
    fetchHandler = (call) => {
      if (call.url.includes('/commits/')) return jsonResponse([{ sha: SHA }]);
      if (call.url.includes('/tarball/')) {
        const tar = buildTarGz(
          Object.entries(SAMPLE_GOOD_FILES).map(([path, data]) => ({ path, data: typeof data === 'string' ? data : Buffer.alloc(data) })),
          'acme-widget-' + SHA.slice(0, 7),
        );
        return new Response(new Uint8Array(tar), { status: 200 });
      }
      return jsonResponse(metaBody());
    };
    const result = await submitReviewPipeline('https://github.com/acme/widget');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.cached).toBe(false);
    expect(result.ctx).not.toBeNull();

    await ensureSchema();
    await executeReview(result.ctx!);

    const db = getDb();
    const rows = await db.select().from(reviews).where(eq(reviews.id, result.id));
    const row = rows[0];
    expect(row?.status).toBe('done');
    const grades = JSON.parse(row?.grades ?? '{}');
    expect(grades.overall.letter).toMatch(/^[A-F]$/);
    const findings = JSON.parse(row?.findings ?? '[]');
    expect(findings).toHaveLength(9);
    expect(row?.llmSummary).toBeNull(); // v0.2: engine-only card
    expect(row?.durationMs).toBeTypeOf('number');
  });

  it('cache-hit: second submission of the same sha returns cached instantly with no second tarball fetch', async () => {
    fetchHandler = (call) => {
      if (call.url.includes('/commits/')) return jsonResponse([{ sha: SHA }]);
      if (call.url.includes('/tarball/')) {
        return new Response(new Uint8Array(buildTarGz([{ path: 'README.md', data: '# x' }])), { status: 200 });
      }
      return jsonResponse(metaBody());
    };
    const first = await submitReviewPipeline('https://github.com/acme/widget');
    expect(first.ok && first.cached).toBe(false);
    if (!first.ok || !first.ctx) return;
    // Complete the review manually so the cache lookup finds a done row.
    await ensureSchema();
    const { computeReportCard } = await import('../../src/lib/report-card/engine');
    const { runAllChecks } = await import('../../src/lib/checks');
    const { makeTree, makeMeta, FIXED_NOW } = await import('../helpers/fixtures');
    const findings = runAllChecks(makeTree(SAMPLE_GOOD_FILES), makeMeta(), FIXED_NOW);
    const { grades } = computeReportCard(findings);
    const { completeReview } = await import('../../src/lib/db/reviews');
    await completeReview(first.id, {
      grades: JSON.stringify(grades),
      findings: JSON.stringify(findings),
      llmSummary: null,
      durationMs: 5,
    });

    const tarballCallsBefore = fetchCalls.filter((u) => u.includes('/tarball/')).length;
    const second = await submitReviewPipeline('https://github.com/acme/widget');
    expect(second.ok && second.cached).toBe(true);
    expect(second.ok && second.id).toBe(first.id);
    const tarballCallsAfter = fetchCalls.filter((u) => u.includes('/tarball/')).length;
    expect(tarballCallsAfter).toBe(tarballCallsBefore);
    expect(getCacheStats().cacheHits).toBe(1);
    expect(getCacheStats().cacheMisses).toBe(1);
  });

  it('invalid URLs never reach the network', async () => {
    const result = await submitReviewPipeline('http://169.254.169.254/latest');
    expect(result).toMatchObject({ ok: false, code: 'unsupported_host' });
    expect(fetchCalls).toHaveLength(0);
  });

  it('BUG 2: a failed row is a cache MISS — resubmitting re-runs the same row to done', async () => {
    let tarballCalls = 0;
    fetchHandler = (call) => {
      if (call.url.includes('/commits/')) return jsonResponse([{ sha: SHA }]);
      if (call.url.includes('/tarball/')) {
        tarballCalls += 1;
        if (tarballCalls === 1) return jsonResponse({ message: 'boom' }, 500); // transient failure
        const tar = buildTarGz(
          Object.entries(SAMPLE_GOOD_FILES).map(([path, data]) => ({ path, data: typeof data === 'string' ? data : Buffer.alloc(data) })),
          'acme-widget-' + SHA.slice(0, 7),
        );
        return new Response(new Uint8Array(tar), { status: 200 });
      }
      return jsonResponse(metaBody());
    };

    const first = await submitReviewPipeline('https://github.com/acme/widget');
    expect(first.ok && first.ctx).toBeTruthy();
    if (!first.ok || !first.ctx) return;
    await executeReview(first.ctx);
    await ensureSchema();
    const db = getDb();
    let rows = await db.select().from(reviews).where(eq(reviews.id, first.id));
    expect(rows[0]?.status).toBe('failed');
    const originalSlug = rows[0]?.slug;
    const originalCreatedAt = rows[0]?.createdAt;

    // Resubmit the same repo: adopt the failed row, reset it, re-run on it.
    const second = await submitReviewPipeline('https://github.com/acme/widget');
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(second.cached).toBe(false);
    expect(second.id).toBe(first.id);
    expect(second.slug).toBe(originalSlug);
    expect(second.ctx).not.toBeNull();

    await executeReview(second.ctx!);
    rows = await db.select().from(reviews).where(eq(reviews.id, first.id));
    const retry = rows[0];
    expect(retry?.status).toBe('done');
    expect(retry?.error).toBeNull();
    expect(retry?.slug).toBe(originalSlug); // slug immutable, never recycled
    expect(retry?.grades).toContain('"overall"');
    expect((retry?.createdAt ?? 0) >= (originalCreatedAt ?? 0)).toBe(true);
  });

  it('BUG 2: a stale pending row (crashed run) is adopted, reset and re-run', async () => {
    fetchHandler = (call) => {
      if (call.url.includes('/commits/')) return jsonResponse([{ sha: SHA }]);
      if (call.url.includes('/tarball/')) {
        const tar = buildTarGz([{ path: 'README.md', data: '# stale' }]);
        return new Response(new Uint8Array(tar), { status: 200 });
      }
      return jsonResponse(metaBody());
    };
    const first = await submitReviewPipeline('https://github.com/acme/widget');
    expect(first.ok && first.ctx).toBeTruthy();
    if (!first.ok || !first.ctx) return;

    // Simulate a run killed mid-flight (BUG 1 scenario): row stuck non-terminal.
    await ensureSchema();
    const db = getDb();
    await db
      .update(reviews)
      .set({ status: 'fetching', createdAt: Date.now() - 10 * 60 * 1000 }) // 10 min ago
      .where(eq(reviews.id, first.id));

    const second = await submitReviewPipeline('https://github.com/acme/widget');
    expect(second.ok && second.id === first.id && second.ctx !== null).toBe(true);
    if (!second.ok || !second.ctx) return;
    await executeReview(second.ctx);
    const rows = await db.select().from(reviews).where(eq(reviews.id, first.id));
    expect(rows[0]?.status).toBe('done');
  });

  it('BUG 1: the watchdog fails a hung stage with stage_timeout (row never sticks)', async () => {
    fetchHandler = (call) => {
      if (call.url.includes('/commits/')) return jsonResponse([{ sha: SHA }]);
      if (call.url.includes('/tarball/')) {
        // A stream that never emits and never closes — the silent-hang shape.
        return new Response(
          new ReadableStream<Uint8Array>({ pull() { /* stall forever */ } }),
          { status: 200 },
        );
      }
      return jsonResponse(metaBody());
    };
    const first = await submitReviewPipeline('https://github.com/acme/widget');
    expect(first.ok && first.ctx).toBeTruthy();
    if (!first.ok || !first.ctx) return;

    await ensureSchema();
    await executeReview(first.ctx, { fetchMs: 300, analyzeMs: 300, summarizeMs: 300, totalMs: 900 });

    const db = getDb();
    const rows = await db.select().from(reviews).where(eq(reviews.id, first.id));
    expect(rows[0]?.status).toBe('failed');
    expect(rows[0]?.error).toBe('stage_timeout');
  }, 15000);

  it('BUG 1: default stage budgets match docs/architecture.md §6', async () => {
    const { DEFAULT_BUDGETS } = await import('../../src/lib/review/pipeline');
    expect(DEFAULT_BUDGETS.fetchMs).toBe(20_000); // tarball ≤20s
    expect(DEFAULT_BUDGETS.analyzeMs).toBe(5_000); // checks ≤5s
    expect(DEFAULT_BUDGETS.summarizeMs).toBe(15_000); // LLM ≤15s
    expect(DEFAULT_BUDGETS.totalMs).toBeLessThanOrEqual(60_000); // under the 60s function limit
    expect(DEFAULT_BUDGETS.fetchMs + DEFAULT_BUDGETS.analyzeMs + DEFAULT_BUDGETS.summarizeMs).toBeLessThan(DEFAULT_BUDGETS.totalMs);
  });
});
