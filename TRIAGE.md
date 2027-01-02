# Issue triage — 2027-01-02

Every open issue was classified against the code at main (tip of 2027-01-02) during a fleet audit. Delivered plan items are marked CLOSE — they will be closed with a comment after this PR merges. Review findings are KEEP with their evidence.

## KEEP (2)

| # | title | why |
|---|-------|-----|
| #22 | Test: report-card engine is pure and zero-dep (Beacon-vendorable) | Review finding stands at tip: tests/unit/engine-module-graph.test.ts covers the import graph only — vendorable purity of the report-card engine is not fully established. |
| #33 | Hardening: nonce-based CSP (replace script-src 'unsafe-inline') | Verified unfixed: next.config.ts:21 still ships `script-src 'self' 'unsafe-inline'` (comment defers nonce-based CSP to "future hardening"). |

## CLOSE (24 — delivered, verified at tip)

Build-plan items delivered (spot-checked: #24 → tests/unit/guard.test.ts guard rejection matrix; #25 → .github/dependabot.yml npm-audit/Dependabot wiring).

- #1 — Check C1: tests-presence — runner detection + test inventory
- #2 — Check C2: ci-workflow — workflow inventory + test-job detection
- #3 — Check C3: readme-quality — length, sections, badges
- #4 — Check C4: license — file detection + SPDX classification
- #5 — Check C5: gitignore — artifact coverage incl. .env*
- #6 — Check C6: dependency-health — lockfile, pinning, bundled advisories
- #7 — Check C7: todo-count — TODO/FIXME density
- #8 — Check C8: largest-files — repo hygiene
- #9 — Check C9: commit-recency — last push staleness
- #10 — Security: URL guard — exact github.com host allowlist + path regex
- #11 — Security: reject private repos & 404 with one generic message
- #12 — Security: tarball streaming download — 50MB cap, bomb + tar-slip defense
- #13 — Security: DB-backed rate limit — 5/hr/IP, atomic, salted keys
- #14 — Security: LLM boundary — structured findings only, validated output, no raw HTML
- #15 — Security: single fetch surface — no raw user URLs fetched anywhere
- #16 — Perf: review end-to-end <=60s (stage budgets)
- #17 — Perf: OG image <=1s p95 on the edge
- #18 — Perf: cache hit <=1.5s end-to-end; target >=80% hit ratio in steady state
- #19 — Infra: Vercel project wiring
- #20 — Infra: Turso production database
- #21 — Infra: GitHub Actions CI/deploy workflow + release tagging
- #23 — Test: pinned fixture repos for deterministic check snapshots
- #24 — Test: guard rejection matrix as executable unit tests
- #25 — Chore: npm audit advisory step + Dependabot
