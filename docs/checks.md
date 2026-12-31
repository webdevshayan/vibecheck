# VibeCheck — The 9 Heuristic Checks

Status: normative spec (v0.1). Owner: @webdevshayan.

## Shared types

Every check returns a `CheckResult`:

```ts
interface CheckResult {
  id: CheckId;                    // 'tests-presence' | 'ci-workflow' | 'readme-quality' | 'license'
                                  // | 'gitignore' | 'dependency-health' | 'todo-count'
                                  // | 'largest-files' | 'commit-recency'
  score: number;                  // 0–100 integer
  subGrades: SubGradeKey[];       // which sub-grades this score feeds ('security'|'tests'|'docs'|'architecture')
  weight: number;                 // weight of this check within each of its sub-grades (see §11)
  detail: Record<string, unknown>;// check-specific structured evidence (feeds LLM + UI)
  hotspots?: Hotspot[];           // optional: { file: string, line?: number, message: string, fix: string }
}
```

**Grade mapping (single source, shared with Beacon engine):** `A ≥ 90, B ≥ 80, C ≥ 70, D ≥ 60, E ≥ 50, F < 50`. Applied to every check score, every sub-grade average, and the overall score. Sub-grade score = weighted mean of its contributing checks (§11); overall score = weighted mean of the four sub-grade scores (Security 30%, Tests 25%, Docs 20%, Architecture 25%).

**Input contract:** all checks receive the same two arguments — `tree: RepoTree` (extracted tarball in memory: map of `path → { bytes: number, text?: string, lines?: number }`; text is decoded only for extensions on the text allowlist ≤512KB) and `meta: RepoMeta` (GitHub API metadata: default branch, pushed_at, language, stars, license SPDX). No check performs network I/O, ever.

---

## C1 — tests-presence

**Input:** tree paths; parsed `package.json` (root + `workspaces/*` if monorepo).

**Logic:** (a) count top-level and `*/` directories named `test|tests|__tests__|spec|e2e|cypress` containing ≥1 file; (b) count files matching `*.test.*|*.spec.*|test_*.py|*_test.go|*Test.java|*.test.js(x|ts)` anywhere; (c) detect a test runner in `package.json`: scripts containing `test` command mapped to jest/vitest/mocha/mava/pytest/go test/cargo test/rake/pytest, or devDependencies containing jest|vitest|mocha|@playwright/test|cypress|pytest|go.

**Scoring (0–100):** start 0. +50 if a runner is detected (in scripts *or* devDependencies). +25 if ≥1 test directory exists. +25 scaled by test file count: 1–3 files → +10, 4–10 → +15, >10 → +25. Monorepo counts aggregate across workspace roots. Bonus cap: 100. Edge cases: no `package.json` (non-JS repo) → skip (c), score on (a)+(b) scaled ×2 (so directory + files can reach 100 alone); zero test files and no runner → 0.

**detail:** `{ runner, script: string|null, testDirs: string[], testFileCount, samples: string[] /* ≤5 paths */ }`.

**subGrades:** `['tests']`. **hotspots:** if score <50, one hotspot on the repo root path: "no test runner detected" → fix "add vitest/jest and a `test` script covering the core module".

## C2 — ci-workflow

**Input:** tree paths under `.github/workflows/` (yml/yaml).

**Logic:** list workflow files; grep text (yaml decoded) for job keys: `ci|test|build|lint|release|deploy|e2e`; detect known CI platforms as fallback (`.circleci/config.yml`, `.gitlab-ci.yml`, `azure-pipelines.yml`, `Jenkinsfile`, `.travis.yml`).

**Scoring:** 0 workflows anywhere → 0. 1 workflow → 60. 2–3 → 80. ≥4 → 90. +10 if a workflow contains a test job (runner name matches `npm test|vitest|jest|pytest|go test|cargo test|make test`); cap 100.

**detail:** `{ workflows: string[] /* ≤10 filenames */, hasTestJob, platforms: string[] }`.

**subGrades:** `['tests', 'architecture']`. **hotspots:** score = 0 → ".github/workflows missing" → fix "add a CI workflow running lint+test on push/PR".

## C3 — readme-quality

**Input:** `README.md` (or `.md` case variants, `readme.txt` last resort) at root, decoded; badges are markdown `![...](...)` image links in the first 30 lines.

**Logic:** byte length; heading inventory (h2 count, presence of headings matching /install|setup|getting started/i, /usage|example|quickstart/i, /contribut/i, /license/i, /api|docs|documentation/i); badge count.

**Scoring:** base from length: <500 bytes → 10; 500–1.5KB → 35; 1.5–4KB → 60; 4–12KB → 80; >12KB → 90 (diminishing: a wall of text isn't quality). Then +8 per section found (install/usage/contributing/license/docs; max +30), +5 if ≥3 badges, +2 if a code fence exists (usage examples). Cap 100. Missing README entirely → 0 with hotspot.

**detail:** `{ exists, bytes, h2Count, sectionsFound: string[], badgeCount, hasCodeFence }`.

**subGrades:** `['docs']`. **hotspots:** no README → "README.md missing" → fix "add install, usage, and license sections"; <500 bytes → same with "thin README".

## C4 — license

**Input:** root file list; decoded LICENSE file if present.

**Logic:** detect file by exact-ish name match: `LICENSE|LICENCE|COPYING|LICENSE.md|LICENSE.txt|UNLICENSE`. Classify SPDX by first 40 lines regex: MIT, Apache-2.0, GPL-2.0/3.0, BSD-2/3-Clause, ISC, MPL-2.0, Unlicense, CC0-1.0; else "custom/unknown". Cross-check `meta.license.spdx_id` from the API; prefer the file's classification, record mismatch.

**Scoring:** no license file → 0. Recognized permissive (MIT/ISC/BSD/Apache/MPL/Unlicense/CC0) → 100. Copyleft (GPL family) → 70 (valid, but downstream-restrictive). Custom/unknown text → 50. `meta.license.spdx_id === 'NOASSERTION'` and no file → 0.

**detail:** `{ file: string|null, spdx: string|null, apiSpdx: string|null, mismatch: boolean }`.

**subGrades:** `['security', 'docs']` (a missing license is both a legal and a hygiene defect). **hotspots:** score 0 → "no LICENSE file" → fix "add an MIT LICENSE file"; mismatch → note only, no hotspot.

## C5 — gitignore

**Input:** root `.gitignore` (decoded); tree paths.

**Logic:** present? line count; does it cover the runtime's artifacts? Detect known patterns per primary language (from `meta.language`): Node (`node_modules/`, `.env*`, `dist/|build/`), Python (`__pycache__/`, `.venv|venv/`, `*.pyc`), Go (`/bin`, binary patterns), Rust (`/target`), general (`.DS_Store`, IDE dirs).

**Scoring:** missing → 0. Present: +40 base. +20 per covered artifact category (Node: node_modules / env files / build output; up to 3 categories → +60). `.env` or `.env.*` coverage specifically +10 (security-relevant). `.DS_Store` only (a stub gitignore) → capped at 30.

**detail:** `{ exists, lines, covers: string[], ignoresEnvFiles }`.

**subGrades:** `['security', 'architecture']`. **hotspots:** missing → ".gitignore missing" → fix "add .gitignore for node_modules, dist, and .env"; present but not ignoring `.env*` → ".env files not ignored" → fix "add `.env*` to .gitignore".

## C6 — dependency-health

**Input:** `package.json` (root + workspaces), lockfile presence (`package-lock.json|yarn.lock|pnpm-lock.yaml|bun.lockb`), `requirements*.txt|pyproject.toml|Cargo.toml|go.mod` for non-JS.

**Logic:** (a) lockfile present? (b) parse dependencies+devDependencies: count `pinned` (exact `x.y.z`), `tilde/caret` (`~`/`^`), `wildcard` (`*`, `latest`, bare tag). (c) bundled advisory list (static, committed in `lib/checks/advisories.ts` — never a network call): notoriously deprecated/renamed/vulnerable packages, each with a one-line reason. Initial list: `left-pad`, `event-stream`, `request`, `node-uuid`, `colors` (v1.4+ protestware), `faker` (→ `@faker-js/faker`), `tslint` (→ eslint), `istanbul` (→ nyc), `crypto-js <4.2.0` (CVE-2023-46233, only when version parseable), `lodash <4.17.21` (prototype pollution series), `moment` (deprecated → dayjs/date-fns), `querystring` (→ URLSearchParams), `glob <9` (rewrite), `rimraf <4` (→ fs.rm).

**Scoring:** start 0. No manifest at all → 40 (score N/A-ish; small-script repos) — record `manifest: false`. +40 if a lockfile exists. Pinned-share bonus: pinned+caret ≥80% of deps → +20; wildcard share >10% → −15 (floor 0). Each advisory hit −15 (floor 0). Cap 100.

**detail:** `{ manifest, lockfile: string|null, total, pinned, caret, wildcard, advisories: [{ pkg, reason }] }`.

**subGrades:** `['security', 'architecture']`. **hotspots:** per advisory hit (max 2 hotspots from this check): `"request" is deprecated` → fix "migrate to native fetch"; wildcard share >10% → "X% of deps are unpinned" → fix "pin ranges or commit a lockfile".

## C7 — todo-count

**Input:** decoded text files (allowlisted extensions, ≤512KB each, skip `node_modules`, `dist`, vendored dirs, minified `*.min.*`).

**Logic:** count regex matches per file: `\b(TODO|FIXME|HACK|XXX)\b[:( ]` (word-bounded to avoid `todo` in prose). Record top files by count. Threshold tuned to repo size: density = matches per 1000 lines of scanned code.

**Scoring:** density 0 → 100. >0–0.5 → 85. 0.5–1.5 → 70. 1.5–4 → 50. 4–10 → 30. >10 → 10. (High TODO density signals unfinished work; small absolute counts in big repos are fine.)

**detail:** `{ total, density, topFiles: [{ file, count }] /* ≤5 */ }`.

**subGrades:** `['architecture']`. **hotspots:** density >1.5 → "{n} TODO/FIXME in {topFile}" → fix "triage or ticket the outstanding work".

## C8 — largest-files

**Input:** tree (all files, binary included).

**Logic:** sort by bytes; take top 10. Flags: any file >1MB that is not a vendored/asset norm (allow `.png/.jpg/.woff/.woff2/.zip` data assets, lockfiles, generated `*-lock.json`), any file >5MB (always flagged), committed `node_modules/` paths, committed binaries >512KB with source-looking names.

**Scoring:** start 100. −10 per file >1MB not on the asset allowlist (max −50). −20 per file >5MB (max −60, stacking with the above; floor 0). −20 if `node_modules/` is committed at all (floor 0). Zero large files → 100.

**detail:** `{ largest: [{ file, bytes }] /* ≤10 */, flagged: [{ file, bytes, reason }], committedNodeModules }`.

**subGrades:** `['architecture']`. **hotspots:** per flagged file (max 2): "{file} is {mb}MB" → fix "remove from git and use releases/LFS".

## C9 — commit-recency

**Input:** `meta.pushed_at`, `meta.updated_at`, `meta.created_at` (ISO strings from the API).

**Logic:** `days = now − pushed_at`. (No network call; the API call already happened.)

**Scoring:** ≤7 days → 100. ≤30 → 90. ≤90 → 75. ≤180 → 55. ≤365 → 35. ≤2y → 15. >2y → 5. (Archived flag from API: if `meta.archived` → cap 30 with note.)

**detail:** `{ pushedAt, daysSincePush, archived }`.

**subGrades:** `['architecture']`. **hotspots:** >365d → "last push {n} days ago" → fix "confirm the project is still maintained before depending on it".

---

## §11 — Weight tables

**Within sub-grades** (weights normalized when some checks are N/A, e.g. non-JS repos skip C1's package.json half; a N/A check drops out and the remaining weights renormalize):

| Sub-grade | Checks (weight) |
|---|---|
| Security | C4 license (0.25), C5 gitignore (0.25), C6 dependency-health (0.50) |
| Tests | C1 tests-presence (0.60), C2 ci-workflow (0.40) |
| Docs | C3 readme-quality (0.55), C4 license (0.45) |
| Architecture | C2 ci (0.20), C6 deps (0.25), C7 todo (0.15), C8 largest-files (0.15), C9 recency (0.25) |

**Overall:** Security 30% · Tests 25% · Docs 20% · Architecture 25%. A check contributing to two sub-grades uses the same raw score in both (no double-count at overall level; sub-grades are computed independently).

## §12 — Determinism rules

- Checks are pure: same tree+meta → identical results, byte-for-byte JSON (key order canonicalized before hashing, though the cache key is owner/name/sha only).
- No check reads the network, the clock (except C9 via meta), the filesystem, or env vars.
- Every check must complete on a 50MB tarball in <600ms (per-check budget; enforced by a perf test in the engine suite).
- N/A outputs are explicit: a check may return `{ na: true, reason: string }` instead of a score; N/A checks are excluded from sub-grade math and UI rows are shown greyed with the reason.
