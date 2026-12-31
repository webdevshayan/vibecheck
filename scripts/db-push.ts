/**
 * npm run db:push — recreate the two tables from the committed schema against
 * the resolved DATABASE_URL (file: in dev/CI, libsql:// in prod). Idempotent.
 */
import { ensureSchema } from '../src/lib/db/client';
import { getAppConfig } from '../src/lib/config';

async function main() {
  const cfg = getAppConfig();
  await ensureSchema();
  console.log(`[db:push] schema ready at ${cfg.databaseUrl}`);
  process.exit(0);
}

main().catch((err: unknown) => {
  console.error('[db:push] failed:', err instanceof Error ? err.message : String(err));
  process.exit(1);
});
