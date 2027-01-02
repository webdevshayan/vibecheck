# vibecheck

**Instant repo report cards.** Paste a public GitHub repo URL and get a grade: overall A–F plus four sub-grades (Security, Tests, Docs, Architecture) with 3 concrete hot spots (file:line + one-line fix) and 3 strengths.

VibeCheck never clones and never shows your code. It downloads the tarball via the GitHub API, runs 9 deterministic heuristic checks (tests, CI, README, license, .gitignore, dependency health, TODO density, repo hygiene, commit recency), and sends only the structured scores to an LLM for a short summary. Results are cached by repo + commit, so re-grading the same commit is instant.

- Shareable report at `/r/{slug}` with a generated OG image
- Live progress while grading (`/review/{id}`)
- Rate-limited and hardened: only `github.com` URLs, 50MB tarball cap, no raw URLs fetched anywhere else

## Quickstart

```bash
git clone https://github.com/webdevshayan/vibecheck && cd vibecheck
npm install
cp .env.example .env.local        # fill in the values (local dev uses a file: DB)
npm run db:push                   # create reviews + rate_limits (file:./data/vibecheck.db)
npm run dev                       # http://localhost:3000
```

Environment — all server-side only, never `NEXT_PUBLIC_*`:

| Var | Required | Example / notes |
|---|---|---|
| `DATABASE_URL` | yes | `file:./data/vibecheck.db` for dev/CI, `libsql://…` for Turso in prod |
| `DATABASE_AUTH_TOKEN` | prod only | Turso token; ignored for `file:` URLs |
| `GH_TOKEN` | yes | GitHub PAT (`public_repo` scope) for metadata + tarball |
| `LLM_BASE_URL` | yes | `https://openrouter.ai/api/v1` (any OpenAI-compatible endpoint works) |
| `LLM_API_KEY` | yes | LLM API key |
| `LLM_MODEL` | yes | `meta-llama/llama-3.3-70b-instruct` |
| `TARBALL_MAX_BYTES` | no | default `52428800` (50MB per-repo cap) |
| `RATE_LIMIT_PER_HOUR` | no | default `5` reviews/hour/IP |
| `RATE_LIMIT_SALT` | no | salt for hashed rate-limit keys; dev: any fixed string, prod: rotated daily |
| `GH_API_BASE` | no | internal override for tests (`https://api.github.com` default); never user-controlled |
| `SITE_URL` | no | public origin for canonical URLs, OG images, robots.txt and sitemap.xml; defaults to the production deployment URL |

## The 9 checks

1. Tests presence (dirs, runner, file count) · 2. CI workflows · 3. README quality · 4. License · 5. .gitignore · 6. Dependency health (lockfile, pinning, bundled advisory list) · 7. TODO/FIXME density · 8. Largest files (repo hygiene) · 9. Commit recency. Graded A ≥90 / B ≥80 / C ≥70 / D ≥60 / E ≥50 / F <50 — full scoring rules in [docs/checks.md](docs/checks.md).

## Development

```bash
npm run lint        # eslint (flat config, next/core-web-vitals)
npm run typecheck   # tsc --noEmit (strict + noUncheckedIndexedAccess)
npm test            # vitest: unit + integration E2E (offline; GitHub & LLM are mocked)
npm run test:unit   # unit tests only
npm run smoke       # hits /api/health + one review + one OG fetch against a deployed URL
```

Tests use **Vitest**: the engine is pure functions, so a Vite-native runner keeps
unit suites fast and the E2E (which boots the built app against local mock
GitHub/LLM servers) shares the same config. No network is required for any test.

## Docs

| Doc | What's in it |
|---|---|
| [docs/architecture.md](docs/architecture.md) | stack, module map, review flow, latency budget |
| [docs/checks.md](docs/checks.md) | exact inputs/scoring/weights for all 9 checks |
| [docs/security.md](docs/security.md) | SSRF gates, tarball caps, LLM boundary, rate limits |
| [docs/data-model.md](docs/data-model.md) | Drizzle schema, cache-by-sha, slug design |
| [docs/api.md](docs/api.md) | pages, server actions, endpoints, error taxonomy |
| [docs/release-plan.md](docs/release-plan.md) | v0.1 → v0.4 milestones + acceptance criteria |

The report-card engine (`lib/report-card/`) is a pure, zero-dependency module: structured findings in, grades + letters out, designed to be vendored into sibling projects (Beacon) as-is.

## Behind the code

This project is built AI-assisted, and the git history shows it: some commits were written by coding agents working from a task plan, and the issue tracker mixes agent-opened plan items with human review findings. What stays human: the direction, the tradeoffs, and the sign-off on what ships. Security incidents are documented in SECURITY.md rather than scrubbed.

## License

MIT — see [LICENSE](LICENSE).

> CI runs lint/typecheck/build/tests on every push and PR (Node 20, 10m timeout); `main` auto-deploys to Vercel.
