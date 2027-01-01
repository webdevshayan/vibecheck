# VibeCheck — Architecture

Status: normative spec (v0.1). Owner: @webdevshayan.
Related: [checks.md](checks.md), [security.md](security.md), [data-model.md](data-model.md), [api.md](api.md), [release-plan.md](release-plan.md).

## 1. Product summary

VibeCheck grades any public GitHub repo. User pastes a URL → server fetches repo metadata + a **tarball** via the GitHub REST API (never `git clone`, never a local `git` binary) → runs ~9 deterministic heuristic checks over the extracted tree → sends **structured findings only** (scores, counts, file names — never file contents) to an LLM for a short strengths/hotspots summary → renders a report card: overall grade A–F, 4 sub-grades (Security, Tests, Docs, Architecture), 3 hot spots (file:line + one-line fix), 3 strengths. Shareable at `/r/{slug}` with an OG image. Results cached by `(owner, name, sha)`.

## 2. Stack (fixed decisions)

| Layer | Choice | Notes |
|---|---|---|
| Framework | Next.js 15 (App Router), React 19 | RSC by default; server actions for the review mutation |
| Language | TypeScript, `"strict": true`, `noUncheckedIndexedAccess: true` | No `any`; every check module returns a typed union |
| Styling | Tailwind CSS v4 | No component library; report card is one server component |
| DB | Turso (libsql) via `@libsql/client` + Drizzle ORM | Dev/CI: `DATABASE_URL=file:./data/vibecheck.db`; prod: `libsql://...` |
| OG images | `@vercel/og` (`ImageResponse`) in an edge runtime route | Target render ≤1s; no DB access from the route |
| LLM | OpenAI-compatible HTTP endpoint | Config: `LLM_BASE_URL` + `LLM_API_KEY` + `LLM_MODEL`; verified: OpenRouter `meta-llama/llama-3.3-70b-instruct` |
| GitHub access | REST API via `fetch`, `GH_TOKEN` server-side only | Metadata endpoint + tarball endpoint; tarball downloaded as a **stream**, size-capped at 50MB |
| Deploy | Vercel (Node runtime for actions/heuristics; edge for OG) | GitHub Actions runs CI on every push/PR |
| Tests | Vitest (unit) + a small `tsx` smoke script | Engine is pure functions → trivially testable |

### Env vars (complete list)

| Var | Scope | Required | Example |
|---|---|---|---|
| `DATABASE_URL` | server | yes | `file:./data/vibecheck.db` (dev/CI) or `libsql://…` (prod) |
| `DATABASE_AUTH_TOKEN` | server | prod only | Turso token; ignored for `file:` URLs |
| `GH_TOKEN` | server | yes | PAT with `public_repo` scope |
| `LLM_BASE_URL` | server | yes | `https://openrouter.ai/api/v1` |
| `LLM_API_KEY` | server | yes | OpenRouter key |
| `LLM_MODEL` | server | yes | `meta-llama/llama-3.3-70b-instruct` |
| `TARBALL_MAX_BYTES` | server | no (default `52428800`) | 50MB per-repo cap |
| `RATE_LIMIT_PER_HOUR` | server | no (default `5`) | reviews per IP window |

There is deliberately **no** `OPENAI_API_KEY`: the `LLM_*` trio keeps any OpenAI-compatible endpoint swappable. Secrets are read only server-side (never `NEXT_PUBLIC_*`), never logged, never committed.

## 3. Module map

```
src/
  app/
    page.tsx                  # landing + URL input (client island, small)
    review/[id]/page.tsx      # live progress → redirects to /r/{slug} when done
    r/[slug]/page.tsx         # public share page (RSC, cached)
    r/[slug]/opengraph-image.tsx  # @vercel/og edge route
    api/health/route.ts       # /api/health
    actions.ts                # 'use server' — submitReview
  lib/
    github/
      client.ts               # fetch wrappers: getRepoMeta, getTarball (stream), DEFAULT branch resolution
      guard.ts                # URL parsing + validation (security.md §2)
      tarball.ts              # stream→50MB cap→gunzip→untar→in-memory tree
    checks/
      types.ts                # Finding, CheckId, CheckResult, SubGradeKey
      index.ts                # CHECKS registry (ordered), runAllChecks(tree, meta)
      tests-presence.ts       # C1
      ci-workflow.ts          # C2
      readme-quality.ts       # C3
      license.ts              # C4
      gitignore.ts            # C5
      dependency-health.ts    # C6
      todo-count.ts           # C7
      largest-files.ts        # C8
      commit-recency.ts       # C9
    report-card/
      types.ts                # GradeLetter, SubGrades, ReportCard
      engine.ts               # computeReportCard(findings): grades + letter  ← PURE, ZERO DEPS, vendored by Beacon
      letters.ts              # 0-100 → A/B/C/D/E/F mapping (shared single source)
      hotspots.ts             # top-3 hot spots from findings
      strengths.ts            # top-3 strengths
    llm/
      summarize.ts            # structured findings → prompt → JSON summary; output treated as untrusted
      schema.ts               # zod schema for LLM response
    db/
      schema.ts               # Drizzle: reviews, rate_limits (data-model.md)
      client.ts               # libsql client factory (file: vs libsql://)
      reviews.ts              # insertReview, getById, getBySlug, findCached(owner,name,sha)
      rate-limit.ts           # consumeRateLimit(key) — atomic
    config.ts                 # env parsing (zod), single source of truth
  tests/                      # vitest: guard, engine, each check, rate-limit
data/                         # gitignored; local sqlite lives here
```

**Shared engine contract (Beacon):** `lib/report-card/engine.ts` + `letters.ts` + `types.ts` form a self-contained, dependency-free module. Inputs: `CheckResult[]` (plain data). Outputs: `{ overall: GradeLetter, sub: { security, tests, docs, architecture }: GradeLetter }`. No imports from `lib/github`, `lib/db`, `lib/llm`, or any npm package — so the identical directory can be vendored into Beacon. Guarded by an ESLint `no-restricted-imports` rule and a unit test asserting the module graph.

## 4. RSC-by-default policy

- Every page/route is a **React Server Component** unless it *must* be interactive.
- The only `"use client"` surfaces in v1: the landing input form (focus + submit UX) and the live-progress view on `/review/{id}`. Everything else (report card, share page, OG route) is server-rendered.
- Server actions (`submitReview`) own all mutations. No route handlers that write, except the rate-limit-adjacent fetch endpoints listed in api.md.
- No client-side data fetching libraries; polling on `/review/{id}` is a plain `useEffect` + `fetch('/api/health')`-style lightweight status check against the action's persisted row.

## 5. Review flow (server action)

```
submitReview(rawUrl)                          # 'use server', Node runtime
 1. parse+validate URL            → guard.ts        (reject non-github, private, malformed)
 2. rate limit                    → rate-limit.ts   (5/hr/IP; 429-equivalent error state)
 3. getRepoMeta(o, r)             → GH API          (404/private → friendly reject)
 4. cache lookup (owner,name,sha) → reviews table   (HIT → return slug immediately; page redirects)
 5. insert review row status='pending' → get id
 6. getTarball → cap 50MB → extract tree in memory
 7. runAllChecks(tree, meta)      → CheckResult[]   (synchronous, <5s budget, no awaits inside checks)
 8. computeReportCard(findings)   → grades + letter (pure engine)
 9. LLM summarize(structured findings only) → 3 hotspots + 3 strengths + 2-sentence blurb, JSON-validated
10. update row: status='done', grades, findings, llm_summary, duration_ms, slug
```

Steps 3–10 run inside the action so `/review/{id}` renders immediately (step 5 precedes 6) and the client can poll `status`/`error`. Steps 7–9 are sequential; there is no worker queue in v1 — a 60s Vercel function timeout is the hard ceiling (see §6).

**Error path:** any failure in 6–9 updates the row to `status='failed'` with a short, safe `error` string (never raw exception text, never repo content). `/review/{id}` shows the failure with a retry button (new action call, cache lookup still applies).

## 6. Latency budget (review ≤ 60s target)

| Step | Budget | Notes |
|---|---|---|
| Guard + rate limit + cache hit | <100ms | cache-hit path: total response is <1s end-to-end |
| `getRepoMeta` | ~300ms | single API call |
| Tarball download (≤50MB) + extract | ≤20s | stream-then-abort at cap; p95 repos are <10MB |
| 9 checks | ≤5s | pure CPU over the tree; regexes precompiled at module load |
| LLM summarize | ≤15s | single non-streaming chat completion; 12s hard client timeout → fallback to "grades only" card (llm_summary nullable) |
| Total | ≤45s p95, 60s hard | Vercel `maxDuration = 60` on the action's route |

Progress stages surfaced on `/review/{id}` (poll the row): `validating → fetching → analyzing → summarizing → done|failed`. Stage transitions are cheap DB writes; no websockets.

## 7. OG image

`app/r/[slug]/opengraph-image.tsx` uses `@vercel/og` on the edge runtime. It reads **only** route params + grade letters (passed via `searchParams` set by the share page's metadata, or a tiny edge-safe KV-free lookup is avoided entirely: the page injects grades into the OG component via Next's `generateMetadata`/`opengraph-image` convention). No DB, no GitHub API, no LLM on the edge: target cold render ≤1s. Visual: report-card motif with a big letter grade, four sub-grades, repo name, VibeCheck wordmark.

## 8. Concurrency, caching, idempotency

- Cache key = `UNIQUE(owner, name, sha)` (data-model.md §2). Same repo+commit → instant `/r/{slug}` redirect from the action (step 4).
- Two concurrent submissions of the same repo: Drizzle insert with `ON CONFLICT DO NOTHING`; the loser re-reads the winner's row and returns its id. No distributed lock needed.
- Re-review of the same commit is refused (cache hit) unless the user hits `?force=1` on the landing flow — which still respects rate limits and creates a *new* row (old slug stays alive; slugs are immutable and never recycled).

## 9. Non-goals (v1)

- No git clone, no local git binary, no GitHub App/OAuth (PAT server-side only).
- No repo content shown to users beyond names/paths/line numbers in hot spots.
- No auth/accounts; no paid tier; no private-repo reviews, ever.
- No streaming LLM tokens into the page — the summary is short (≤120 words); awaiting it is fine and simpler.
