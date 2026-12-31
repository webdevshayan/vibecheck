# VibeCheck — Data Model

Status: normative spec (v0.1). Owner: @webdevshayan. ORM: Drizzle + `@libsql/client`.
Runs against `DATABASE_URL=file:./data/vibecheck.db` in dev/CI and `libsql://…` in production — one schema, no dialect forks.

## 1. Design principles

- Two tables only. Reviews are immutable after completion (re-review creates a new row; old slugs stay alive forever).
- Slugs are the only public identifier; numeric ids never appear in URLs.
- No user table, no auth — the only quasi-user state is `rate_limits`, keyed by salted IP hash.
- JSON columns (`grades`, `findings`) hold validated shapes; the DB is not a query surface over JSON internals in v1.

## 2. `reviews`

| Column | Type (Drizzle) | Null | Notes |
|---|---|---|---|
| `id` | `integer` PK, autoincrement | no | internal only; `/review/{id}` uses it pre-share, `/r/{slug}` does not |
| `repo_url` | `text` | no | the *canonical* `https://github.com/{owner}/{name}` (normalized, original input discarded) |
| `owner` | `text` | no | guard-validated capture |
| `name` | `text` | no | guard-validated capture |
| `sha` | `text` (40) | no | commit sha of the default branch head at fetch time (from `getRepoMeta` → `GET /commits/{default_branch}` or `meta` push sha; must be a full 40-char sha) |
| `status` | `text` enum: `pending \| fetching \| analyzing \| summarizing \| done \| failed` | no | also doubles as progress stage for `/review/{id}` |
| `grades` | `text` (JSON) | null until done | `{ overall: { score, letter }, security: {score,letter}, tests, docs, architecture }` |
| `findings` | `text` (JSON) | null until done | `CheckResult[]` exactly as produced by `runAllChecks` (detail included; hotspots/strengths derived client-side from this by the pure engine, not stored separately) |
| `llm_summary` | `text` (JSON) | yes | validated LLM payload `{ blurb, hotspots[≤3], strengths[≤3] }`; null = grades-only card |
| `error` | `text` | yes | short safe enum-ish string only (`tarball_too_large`, `llm_unavailable`, `github_404`, `rate_limited`); never exception text |
| `created_at` | `integer` (unix ms) | no | `default(unixtime)` |
| `duration_ms` | `integer` | yes | end-to-end server time for the completed review |
| `slug` | `text` (22) | yes, UNIQUE | 16 random bytes → base64url (22 chars, no `=`). Set at creation, not on completion, so `/review/{id}` can redirect the instant status flips. |

**Indexes / constraints:**

```ts
export const reviews = sqliteTable('reviews', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  repoUrl: text('repo_url').notNull(),
  owner: text('owner').notNull(),
  name: text('name').notNull(),
  sha: text('sha').notNull(),
  status: text('status').notNull().default('pending'),
  grades: text('grades'),          // JSON string
  findings: text('findings'),      // JSON string
  llmSummary: text('llm_summary'), // JSON string
  error: text('error'),
  createdAt: integer('created_at').notNull().$defaultFn(() => Date.now()),
  durationMs: integer('duration_ms'),
  slug: text('slug'),
}, (t) => [
  uniqueIndex('reviews_owner_name_sha_uq').on(t.owner, t.name, t.sha),
  uniqueIndex('reviews_slug_uq').on(t.slug),
  index('reviews_created_idx').on(t.createdAt),
]);
```

**Cache is implicit:** `UNIQUE(owner, name, sha)` — the cache lookup is a single `SELECT ... WHERE owner=? AND name=? AND sha=? AND status='done'`. A `pending`/`failed` row for the same triple does *not* count as a hit (a failed row can be retried via update-in-place of the same row if it's still pending, or a fresh row if failed). Note: `libsql`/SQLite `CREATE UNIQUE INDEX` treats NULLs as distinct; since `sha` and `owner`/`name` are NOT NULL this is a non-issue here, and `slug`'s NULL-until-set behavior is safe because uniqueness only matters once it's set.

**Concurrent same-repo inserts:** `INSERT ... ON CONFLICT (owner, name, sha) DO NOTHING` then re-`SELECT`; the losing request adopts the winning row (and if that row is still `pending`, it polls it — effectively request coalescing for free).

## 3. Slug generation

- `slug = base64url(crypto.randomBytes(16))` → 22 chars, 128 bits of entropy. Generated in the server action via Node `crypto` (`randomBytes`), not `Math.random`.
- No `=` padding, URL-safe alphabet `[A-Za-z0-9_-]`. Uniqueness is probabilistically guaranteed; the UNIQUE index is a backstop — on the (astronomically unlikely) conflict, regenerate and retry once.
- Immutability: slugs never rotate or recycle; deleting is out of scope in v1.

## 4. `rate_limits`

Fixed-window counter, one row per (key, window). Key = `sha256(ip + RATE_LIMIT_SALT)` hex (see security.md §4/§6).

| Column | Type | Notes |
|---|---|---|
| `key` | `text` PK (part 1) | salted hash, 64 hex chars |
| `window_start` | `integer` (unix ms) PK (part 2) | floor(now / 1h) * 1h |
| `count` | `integer` | atomic increment target |

```ts
export const rateLimits = sqliteTable('rate_limits', {
  key: text('key').notNull(),
  windowStart: integer('window_start').notNull(),
  count: integer('count').notNull().default(0),
}, (t) => [
  primaryKey({ columns: [t.key, t.windowStart] }),
  index('rate_limits_window_idx').on(t.windowStart),
]);
```

**Atomic consume (single statement, concurrency-safe):**

```sql
INSERT INTO rate_limits (key, window_start, count)
VALUES (?, ?, 1)
ON CONFLICT (key, window_start)
DO UPDATE SET count = count + 1
RETURNING count;
```

`RETURNING count > LIMIT` ⇒ reject. Cleanup: opportunistic `DELETE FROM rate_limits WHERE window_start < now - 2h` piggybacked on each consume (cheap, keeps the table tiny); Turso prod can alternatively run this via its own scheduled endpoint later — out of scope in v1.

## 5. Migrations

- Drizzle Kit with SQL migrations committed under `drizzle/` (`drizzle-kit generate` in dev; `migrate` applied at deploy start and in CI smoke).
- Migration 0000 = both tables exactly as above. No destructive migrations in v1; adding columns is additive-only by policy.
- Local dev: `data/` is gitignored; `npm run db:push` recreates `file:./data/vibecheck.db` from the schema in one command. CI uses the same `file:` URL so tests need no external service.

## 6. Data lifecycle

- Nothing expires in v1. Row size bounded by findings JSON (≤ ~200KB worst case; detail objects are size-capped in checks.md).
- No PII: no raw IPs, no emails, no tokens. The salted-hash key is the only quasi-identifier and exists solely for the rate limit.
- If a row must be removed later (takedown request), the admin deletes by slug; no cascade complexity exists (rate_limits references nothing).
