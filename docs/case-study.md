# What we learned shipping a repo grader: CI green ≠ production green

VibeCheck grades public GitHub repos: paste a URL, get an overall A–F plus Security, Tests, Docs, and Architecture sub-grades, with three hotspots and three strengths. It downloads the tarball via the GitHub API, runs nine deterministic checks in memory, caches results by (owner, name, sha), and never clones or shows your code. It shipped with 237 green tests — then broke in production twice within hours.

## Bug 1: the stream was piped to gunzip twice

The tarball decompressor attached the source stream to gunzip twice — `nodeSource.pipe(gunzip)` and `pipeline(nodeSource, gunzip)` in the same function — so every chunk was written twice. Why did 237 tests stay green? Our mocks handed gunzip a single buffer: the duplicated tail landed after the gzip member boundary and the tar parser ignored it. The real GitHub tarball streams in ~31 chunks; the second pipe corrupted the deflate stream mid-flight (`invalid distance too far back`, Z_DATA_ERROR), mapped to a generic `internal` code and swallowed with no log. Every real review failed; CI never saw it.

The fix decompresses through `pipeline()` only, detects compression by magic bytes (0x1f 0x8b → gunzip; `ustar` at 257 → plain tar), pins `Accept-Encoding: identity`, maps corrupt bodies to a new `tarball_corrupt` code, and makes the E2E mock serve the real shape — a 302 redirect with gzip bytes streamed in 16 KB chunks.

## Bug 2: a failed review poisoned the cache

Cache rows are keyed (owner, name, head sha). Resubmitting a failed review adopted the old row, and `/review/{id}` flashed the stale failure forever — users could never retry. The fix: `findCached` returns done rows only; adopted failed rows become a cache miss, reset in place (same id and slug), and the pipeline re-runs.

Both bugs shared a shape: invisible to single-buffer mocks, reproducible only with production-shaped input — caught by driving the real build through a browser path: fail page, resubmit, same row completing, share page rendering. That scenario is now a permanent E2E.

## The security pass

An adversarial review then found the rate limit bypassable by spoofing `X-Forwarded-For`: Vercel's edge overwrites that header, but our extraction ignored the edge-only one. `ipFromHeaders` now prefers `x-vercel-forwarded-for`, which a proxy can't forge — verified live with six spoofed headers landing in one bucket. It also found cache keys using owner/name as typed, so `DEMO/REPO` and `demo/repo` doubled rows and LLM spend; keys are now canonicalized from GitHub's `full_name`.

## The engine stays deterministic

`lib/report-card/` is a zero-dependency, pure-function module: structured findings in, grades and letters out — vendored into Beacon as-is. The LLM never sees code; it receives counts, paths, and flags, and writes only the blurb and hotspots. Persisted grades are the deterministic recompute — in our injection drill a mock LLM that complied with a planted prompt couldn't move the grade by a point.

## Try it

A real review (real GitHub + real OpenRouter): `webdevshayan/gork` graded **B 85.94** — Security A 98, Tests E 53, Docs A 100, Architecture A 94 — at https://vibecheck-lac-kappa.vercel.app/r/QsDqZ6T_ChtUpBQsiUhieA. After the fixes: typecheck, lint, build clean; 237 tests green (221 unit + 16 E2E).
