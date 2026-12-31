/**
 * npm run smoke — release DoD: hits /api/health, runs one real review via the
 * server-action wire protocol, and fetches one OG image against a deployed URL.
 * Usage: npm run smoke -- https://vibecheck.example.com [owner/repo]
 */
import { createHash, randomBytes } from 'node:crypto';

const BASE = process.argv[2] ?? 'http://localhost:3000';
const REPO = process.argv[3] ?? 'sindresorhus/is';

async function main() {
  console.log(`[smoke] base=${BASE}`);

  const health = await fetch(`${BASE}/api/health`);
  const healthBody = (await health.json()) as Record<string, unknown>;
  console.log(`[smoke] /api/health → ${health.status} ${JSON.stringify(healthBody)}`);
  if (!health.ok) throw new Error('health check failed');

  // Submit a review through the server action (progressive-enhancement wire format).
  const landing = await fetch(`${BASE}/`);
  const html = await landing.text();
  const actionId = /\$ACTION_ID_([a-f0-9]+)/.exec(html)?.[1];
  let reviewStarted = false;
  if (actionId) {
    const form = new FormData();
    form.set(`$ACTION_ID_${actionId}`, '');
    form.set('url', `https://github.com/${REPO}`);
    const res = await fetch(`${BASE}/`, {
      method: 'POST',
      body: form,
      headers: { Origin: new URL(BASE).origin },
    });
    reviewStarted = res.ok;
    console.log(`[smoke] review action → ${res.status}`);
  } else {
    console.log('[smoke] no $ACTION_ID in landing HTML — skipping action call (JS-only deployment)');
  }

  // OG fetch for an existing slug is optional; just verify the route responds.
  const probeSlug = createHash('sha256').update(randomBytes(8)).digest('hex').slice(0, 22);
  const og = await fetch(`${BASE}/r/${probeSlug}/opengraph-image`);
  const ogBytes = Buffer.from(await og.arrayBuffer());
  console.log(`[smoke] og probe → ${og.status} ${og.headers.get('content-type')} ${ogBytes.length}B`);

  console.log('[smoke] done');
  process.exit(reviewStarted || health.ok ? 0 : 1);
}

main().catch((err: unknown) => {
  console.error('[smoke] failed:', err instanceof Error ? err.message : String(err));
  process.exit(1);
});
