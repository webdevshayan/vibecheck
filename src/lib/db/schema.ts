import { integer, primaryKey, sqliteTable, text, uniqueIndex, index } from 'drizzle-orm/sqlite-core';

/**
 * docs/data-model.md §2 — reviews. Immutable after completion; slugs are the
 * only public identifier; cache is the UNIQUE(owner, name, sha) index.
 */
export const reviews = sqliteTable(
  'reviews',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    repoUrl: text('repo_url').notNull(),
    owner: text('owner').notNull(),
    name: text('name').notNull(),
    sha: text('sha').notNull(),
    status: text('status').notNull().default('pending'),
    grades: text('grades'), // JSON string
    findings: text('findings'), // JSON string
    llmSummary: text('llm_summary'), // JSON string
    error: text('error'),
    createdAt: integer('created_at').notNull().$defaultFn(() => Date.now()),
    durationMs: integer('duration_ms'),
    slug: text('slug'),
  },
  (t) => [
    uniqueIndex('reviews_owner_name_sha_uq').on(t.owner, t.name, t.sha),
    uniqueIndex('reviews_slug_uq').on(t.slug),
    index('reviews_created_idx').on(t.createdAt),
  ],
);

/**
 * docs/data-model.md §4 — rate_limits. Fixed-window counter keyed by a
 * salted IP hash (never a raw IP).
 */
export const rateLimits = sqliteTable(
  'rate_limits',
  {
    key: text('key').notNull(),
    windowStart: integer('window_start').notNull(),
    count: integer('count').notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.key, t.windowStart] }), index('rate_limits_window_idx').on(t.windowStart)],
);

export type ReviewRow = typeof reviews.$inferSelect;
export type ReviewStatus = 'pending' | 'fetching' | 'analyzing' | 'summarizing' | 'done' | 'failed';
