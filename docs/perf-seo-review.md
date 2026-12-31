# Performance & SEO Review (2026-12-31)

Setup: production build (`next build` + `next start`) on a local sandbox,
GitHub + LLM mocked for deterministic latency numbers, plus one **real**
review (real GitHub + real OpenRouter) as the production-shaped sanity check.
Local numbers exclude Vercel's edge RTT; function-region dependence is noted
where the code cares.

## Performance

| Target (release-plan v0.4) | Measured | Verdict |
|---|---|---|
| OG route ≤ 1s | **131–145ms** warm, **394–400ms** cold-ish (fresh param combo); real 1200×630 PNG verified | PASS |
| Review wall-time ≤ 60s | **~300ms** end-to-end with mocked GH+LLM (3 distinct repos: 264/266/298ms, action→done incl. `after()` pipeline); **real review 5.6s wall / 4.55s pipeline** (real GitHub fetch + real OpenRouter completion, grade C 78) | PASS (two orders of magnitude of headroom; budgets: fetch 20s / analyze 5s / summarize 15s / total 55s) |
| Cache-hit path ≤ 1.5s | **10–15ms** action latency (3 runs); E2E asserts < 1500ms | PASS |
| Landing TTFB | **9–10ms** warm, 47ms first hit (full response incl. body, force-dynamic RSC) | PASS |
| `/r/{slug}` page | 11–33ms | PASS |

Function-region notes (code-relevant only):
- The review pipeline's `after()` work and the `submitReview` action both run in
  the same function instance (maxDuration 60) — no cross-region round-trip.
- The OG route is `edge` runtime; per-slug cards are parameter-driven
  (`?o=&s=`) so cache keys stay deterministic and immutable per slug
  (`Cache-Control: public, max-age=86400, immutable`).
- `ensureSchema()` / DB client / config are memoized per instance
  (`globalThis`), so no per-request DDL or client churn.

`getCacheStats` semantics: counters increment exactly once per `findCached` call
(hit or miss), per function instance, reset on cold start. `/api/health` exposes
`cacheHits` / `cacheMisses` — a real hit ratio is derivable
(`hits / (hits + misses)`) and was observed moving correctly during the test
(0→3 hits, misses matching fresh submissions). Documented limitation: the ratio
is per-instance (not global); adding a stats table is the only way to make it
global, deliberately out of scope.

## SEO (public pages)

Before this pass the landing had only `<title>` + `meta description`: no
canonical, no `og:*`, no `twitter:*`, 404 on `/robots.txt` and `/sitemap.xml`.

| Surface | Now emits | Verified by |
|---|---|---|
| `/` (landing) | title, meta description, `rel=canonical` → site root, `og:type/site_name/url/title/description/image` (default OG image, 1200×630 PNG at `/opengraph-image`), `twitter:card summary_large_image` + title/description/image, `robots: index, follow`, semantic `<h1>` | E2E "SEO: canonical/OG/Twitter meta…" |
| `/r/{slug}` | `title` (`{owner}/{name} graded {X} on VibeCheck`), description (LLM blurb or grades fallback), self canonical, `og:url`, **absolute `og:image` pointing at `/r/{slug}/opengraph-image?o=&s=`** (grade letters encoded so scrapers get the real card), `twitter:card summary_large_image`, semantic `<h1>` | E2E + live curl against the real `sindresorhus/is` review |
| `/review/{id}` | `robots: noindex, nofollow` (transient progress page) | code + robots.txt rule |
| `/robots.txt` | `User-Agent: *` `Allow: /`, **`Disallow: /review/`**, **`Disallow: /api/`**, `Sitemap:` link | E2E + live |
| `/sitemap.xml` | landing + up to 100 recent public `/r/{slug}` entries (`lastModified` = review creation time); DB failure degrades to a landing-only sitemap, never a 500 | E2E + live (real review listed) |
| `metadataBase` | `SITE_URL` env override, default `https://vibecheck-lac-kappa.vercel.app`; resolves canonical/OG/Twitter URLs — the build-time metadataBase warning is gone (clean `next build`) | build output + unit config tests |

README env table, `.env.example` and `config.ts` reads are in sync
(`SITE_URL`, `RATE_LIMIT_SALT`, `GH_API_BASE` documented).

## Suite health after the pass

- `npm run typecheck` / `npm run lint` / `npm run build`: clean, no warnings.
- `npm test`: **12 files, 237 tests, all green** (221 unit + 16 E2E incl. the
  new SEO assertions, guard-matrix extensions, tar-slip PAX/`.` cases,
  `x-vercel-forwarded-for` priority, and the canonical-cache-key unit test).
