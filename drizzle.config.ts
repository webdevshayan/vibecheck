import { defineConfig } from 'drizzle-kit';

// `db:generate` is offline (reads the schema only). Applying migrations in
// dev/CI happens via `npm run db:push` (idempotent DDL in scripts/db-push.ts);
// prod applies with `npm run db:migrate` against the Turso URL.
export default defineConfig({
  dialect: 'turso',
  schema: './src/lib/db/schema.ts',
  out: './drizzle',
  dbCredentials: {
    url: process.env.DATABASE_URL ?? 'file:./data/vibecheck.db',
    authToken: process.env.DATABASE_AUTH_TOKEN ?? 'unused-for-file-urls',
  },
});
