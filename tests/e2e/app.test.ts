import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { spawn, type ChildProcess } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { chunkedBodyStream } from '../helpers/fixtures';
import { Readable } from 'node:stream';
import { createClient } from '@libsql/client';

/**
 * Integration E2E (release-plan v0.3 / orchestrator contract #8):
 * boot the real Next app (next build + next start), point it at LOCAL mock
 * GitHub + LLM servers (fully offline), submit a pinned small public repo
 * fixture through the real server-action wire protocol, and assert grades,
 * hotspots, the share page, the slug, and the OG route.
 */

const REPO_ROOT = join(import.meta.dirname, '..', '..');
let workDir: string;
let appProcess: ChildProcess | null = null;
let ghServer: Server | null = null;
let llmServer: Server | null = null;
let appPort = 0;
let ghPort = 0;
let llmPort = 0;
let dbPath = '';
/** BUG 2 E2E: when true the mock tarball endpoint 500s (simulated transient failure). */
let flakyTarballFails = false;

const OWNER = 'fixture';
const NAME = 'good-repo';
const SHA = 'e2e'.padEnd(40, '0');

const REPO_FILES: Record<string, string> = {
  'package.json': JSON.stringify({
    name: 'good-repo',
    version: '1.0.0',
    scripts: { test: 'vitest run' },
    devDependencies: { vitest: '1.6.0' },
    dependencies: { zod: '3.23.8', express: '4.19.2' },
  }),
  'package-lock.json': '{"lockfileVersion":3}',
  '.gitignore': 'node_modules/\n.env\n.env.*\ndist/\n',
  '.github/workflows/ci.yml': 'name: ci\non: [push]\njobs:\n  test:\n    steps:\n      - run: npm test\n',
  'LICENSE': 'MIT License\n\nCopyright (c) 2026\n\nPermission is hereby granted, free of charge, to any person obtaining a copy of this software.\n',
  'README.md': `# good-repo\n\n![ci](https://img.shields.io/badge/ci-passing-green)\n![license](https://img.shields.io/badge/license-MIT-blue)\n![tests](https://img.shields.io/badge/tests-green)\n\nA pinned fixture repository used by the VibeCheck integration test.\n\n## Install\n\n\`\`\`bash\nnpm install good-repo\n\`\`\`\n\n## Usage\n\n\`\`\`js\nimport { hello } from 'good-repo';\n\`\`\`\n\n## API\n\nOne function.\n\n## Contributing\n\nPRs welcome.\n\n## License\n\nMIT.\n\n## Notes\n\nThis repository exists only as a grading fixture. It is small and pinned so\nthe integration suite is deterministic and fully offline.\n`,
  'src/index.ts': '// TODO: polish\nexport function hello(): string {\n  return "hello";\n}\n',
  'tests/index.test.ts': 'import { test } from "vitest";\ntest("t", () => {});\n',
};

const LLM_SUMMARY = {
  blurb: 'A tidy fixture repo: solid license, CI and tests; minor TODO debt.',
  hotspots: [
    { file: 'src/index.ts', line: 1, message: 'TODO debt in the core module', fix: 'ticket the outstanding work' },
  ],
  strengths: ['License is MIT', 'CI runs tests on push'],
};

function buildTarGzE2E(): Buffer {
  const chunks: Buffer[] = [];
  for (const [path, data] of Object.entries(REPO_FILES)) {
    const buf = Buffer.from(data, 'utf8');
    const block = Buffer.alloc(512, 0);
    block.write(`${OWNER}-${NAME}-${SHA.slice(0, 7)}/${path}`.slice(0, 100), 0, 100, 'utf8');
    block.write('0000644\0', 100, 8, 'utf8');
    block.write(buf.length.toString(8).padStart(11, '0') + '\0', 124, 12, 'utf8');
    block.write('        ', 148, 8, 'utf8');
    block.write('0', 156, 1, 'utf8');
    block.write('ustar\0', 257, 6, 'utf8');
    block.write('00', 263, 2, 'utf8');
    let checksum = 0;
    for (let i = 0; i < 512; i++) checksum += block[i] ?? 0;
    block.write(checksum.toString(8).padStart(6, '0') + '\0 ', 148, 8, 'utf8');
    chunks.push(block);
    chunks.push(buf);
    const rem = buf.length % 512;
    if (rem !== 0) chunks.push(Buffer.alloc(512 - rem));
  }
  chunks.push(Buffer.alloc(1024));
  return gzipSync(Buffer.concat(chunks), { level: 1 });
}

/** Minimal deterministic tarball for ad-hoc repos (rate-limit E2E). */
function buildMiniTarGz(owner: string, name: string): Buffer {
  const chunks: Buffer[] = [];
  const files = [`${owner}-${name}-${SHA.slice(0, 7)}/README.md`, `${owner}-${name}-${SHA.slice(0, 7)}/LICENSE`];
  const contents = ['# mini\n', 'MIT License\n\nPermission is hereby granted, free of charge.\n'];
  files.forEach((path, i) => {
    const buf = Buffer.from(contents[i] ?? '', 'utf8');
    const block = Buffer.alloc(512, 0);
    block.write(path.slice(0, 100), 0, 100, 'utf8');
    block.write('0000644\0', 100, 8, 'utf8');
    block.write(buf.length.toString(8).padStart(11, '0') + '\0', 124, 12, 'utf8');
    block.write('        ', 148, 8, 'utf8');
    block.write('0', 156, 1, 'utf8');
    block.write('ustar\0', 257, 6, 'utf8');
    block.write('00', 263, 2, 'utf8');
    let checksum = 0;
    for (let j = 0; j < 512; j++) checksum += block[j] ?? 0;
    block.write(checksum.toString(8).padStart(6, '0') + '\0 ', 148, 8, 'utf8');
    chunks.push(block, buf);
    const rem = buf.length % 512;
    if (rem !== 0) chunks.push(Buffer.alloc(512 - rem));
  });
  chunks.push(Buffer.alloc(1024));
  return gzipSync(Buffer.concat(chunks), { level: 1 });
}

interface MockResponse {
  status: number;
  body?: Buffer | ReadableStream<Uint8Array>;
  headers?: Record<string, string>;
}

function jsonHandler(server: Server, handler: (req: { url?: string; method?: string }) => MockResponse): void {
  server.on('request', (req, res) => {
    const result = handler(req);
    res.writeHead(result.status, result.headers ?? {});
    if (result.body === undefined) {
      res.end();
    } else if (Buffer.isBuffer(result.body)) {
      res.end(result.body);
    } else {
      // Stream bodies flow exactly like real network responses (many chunks).
      Readable.fromWeb(result.body as Parameters<typeof Readable.fromWeb>[0]).pipe(res);
    }
  });
}

async function waitFor(fn: () => Promise<boolean>, timeoutMs: number, what: string): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      if (await fn()) return;
    } catch {
      /* retry */
    }
    await new Promise((r) => setTimeout(r, 400));
  }
  throw new Error(`timeout waiting for ${what}`);
}

beforeAll(async () => {
  workDir = mkdtempSync(join(tmpdir(), 'vibecheck-e2e-'));
  dbPath = join(workDir, 'e2e.db');

  // --- mock GitHub API server ---
  const gh = createServer();
  ghServer = gh;
  jsonHandler(gh, (req): MockResponse => {
    const url = req.url ?? '';
    // Serve ANY owner/repo so the rate-limit E2E can submit distinct repos.
    // Handles both the API path and the codeload redirect target.
    const repoMatch = /^(?:\/repos|\/codeload)\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)/.exec(url);
    if (!repoMatch) return { status: 404, body: Buffer.from('{}') };
    const owner = repoMatch[1] ?? 'unknown';
    const name = repoMatch[2] ?? 'unknown';
    const sha = SHA;
    if (url.includes('/commits/')) {
      return { status: 200, body: Buffer.from(JSON.stringify([{ sha }])) };
    }
    if (url.includes('/tarball/')) {
      if (flakyTarballFails) return { status: 500, body: Buffer.from('boom') };
      // The REAL GitHub shape: 302 → CDN-ish host → gzip FILE body streamed in
      // many chunks, no transport Content-Encoding.
      return {
        status: 302,
        headers: { location: `http://127.0.0.1:${ghPort}/codeload/${owner}/${name}/legacy.tar.gz/refs/heads/main` },
      };
    }
    if (url.startsWith('/codeload/')) {
      const tar = owner === OWNER && name === NAME ? buildTarGzE2E() : buildMiniTarGz(owner, name);
      return {
        status: 200,
        body: chunkedBodyStream(tar),
        headers: { 'content-type': 'application/x-gzip', 'content-length': String(tar.length) },
      };
    }
    return {
      status: 200,
      body: Buffer.from(
        JSON.stringify({
          full_name: `${owner}/${name}`,
          default_branch: 'main',
          pushed_at: new Date(Date.now() - 3 * 86_400_000).toISOString(),
          created_at: '2025-01-01T00:00:00Z',
          language: 'TypeScript',
          stargazers_count: 7,
          size: 120,
          archived: false,
          private: false,
          license: { spdx_id: 'MIT' },
        }),
      ),
    };
  });
  await new Promise<void>((resolve) => gh.listen(0, '127.0.0.1', resolve));
  ghPort = (gh.address() as { port: number }).port;

  // --- mock LLM server (OpenAI-compatible) ---
  const llm = createServer();
  llmServer = llm;
  jsonHandler(llm, (req) => {
    if ((req.url ?? '').includes('/chat/completions')) {
      return {
        status: 200,
        body: Buffer.from(JSON.stringify({ choices: [{ message: { content: JSON.stringify(LLM_SUMMARY) } }] })),
      };
    }
    return { status: 404, body: Buffer.from('{}') };
  });
  await new Promise<void>((resolve) => llm.listen(0, '127.0.0.1', resolve));
  llmPort = (llm.address() as { port: number }).port;

  // --- build (if CI didn't already) and boot the app ---
  if (!existsSync(join(REPO_ROOT, '.next', 'BUILD_ID'))) {
    await new Promise<void>((resolve, reject) => {
      const build = spawn('npx', ['next', 'build'], { cwd: REPO_ROOT, stdio: 'inherit', env: { ...process.env, NEXT_TELEMETRY_DISABLED: '1' } });
      build.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`next build exited ${code}`))));
    });
  }

  appPort = 4300 + Math.floor(Math.random() * 200);
  appProcess = spawn(
    'npx',
    ['next', 'start', '-p', String(appPort), '-H', '127.0.0.1'],
    {
      cwd: REPO_ROOT,
      stdio: 'pipe',
      env: {
        ...process.env,
        NODE_ENV: 'production',
        DATABASE_URL: `file:${dbPath}`,
        GH_TOKEN: 'e2e-token',
        GH_API_BASE: `http://127.0.0.1:${ghPort}`,
        GH_REDIRECT_ALLOW_HOSTS: '127.0.0.1', // test-infra only: allow the mock's local redirect hop
        LLM_BASE_URL: `http://127.0.0.1:${llmPort}/v1`,
        LLM_API_KEY: 'e2e-key',
        LLM_MODEL: 'e2e-model',
        RATE_LIMIT_SALT: 'e2e-salt',
        RATE_LIMIT_PER_HOUR: '5',
        NEXT_TELEMETRY_DISABLED: '1',
      },
    },
  );
  appProcess.stdout?.on('data', () => undefined);
  appProcess.stderr?.on('data', (d: Buffer) => process.stderr.write(`[next] ${d}`));

  await waitFor(async () => {
    const res = await fetch(`http://127.0.0.1:${appPort}/api/health`);
    return res.ok;
  }, 60_000, 'next server readiness');

  // One shared read client with a busy timeout — the app's after() pipeline
  // writes concurrently with these polling reads (cross-process SQLite).
  sharedDbClient = createClient({ url: `file:${dbPath}` });
  await sharedDbClient.execute('PRAGMA busy_timeout = 5000');
}, 240_000);

afterAll(async () => {
  appProcess?.kill('SIGTERM');
  ghServer?.close();
  llmServer?.close();
  await new Promise((r) => setTimeout(r, 300));
  rmSync(workDir, { recursive: true, force: true });
});

/** Extract the server action id for `submitReview` from the built manifest. */
function findActionId(): string {
  const manifest = JSON.parse(readFileSync(join(REPO_ROOT, '.next', 'server', 'server-reference-manifest.json'), 'utf8')) as {
    node?: Record<string, { exportedName?: string }>;
  };
  for (const [id, info] of Object.entries(manifest.node ?? {})) {
    if (info.exportedName === 'submitReview') return id;
  }
  throw new Error('submitReview action id not found in server-reference-manifest.json');
}

async function submitViaServerAction(repoUrl: string, ip?: string): Promise<void> {
  const actionId = findActionId();
  const form = new FormData();
  form.set(`$ACTION_ID_${actionId}`, '');
  form.set('url', repoUrl);
  const headers: Record<string, string> = { Origin: `http://127.0.0.1:${appPort}` };
  if (ip) headers['x-forwarded-for'] = ip; // no proxy locally — simulates a distinct client IP
  const res = await fetch(`http://127.0.0.1:${appPort}/`, {
    method: 'POST',
    body: form,
    headers,
    redirect: 'manual',
  });
  await res.arrayBuffer().catch(() => undefined);
  if (res.status >= 500) throw new Error(`action POST failed with ${res.status}`);
}

let sharedDbClient: ReturnType<typeof createClient> | null = null;

function dbClient() {
  if (!sharedDbClient) throw new Error('dbClient used before beforeAll initialized it');
  return sharedDbClient;
}

async function pollDoneReview(timeoutMs = 45_000): Promise<{ id: number; slug: string; grades: string; findings: string; llm_summary: string | null }> {
  const client = dbClient();
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const result = await client.execute('SELECT id, slug, grades, findings, llm_summary, status FROM reviews ORDER BY id DESC LIMIT 1');
    const row = result.rows[0];
    if (row && row.status === 'done') {
      return {
        id: Number(row.id),
        slug: String(row.slug),
        grades: String(row.grades),
        findings: String(row.findings),
        llm_summary: row.llm_summary === null ? null : String(row.llm_summary),
      };
    }
    if (row && row.status === 'failed') {
      throw new Error(`review failed with error: ${String(row.error)}`);
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error('review did not complete in time');
}

describe('VibeCheck E2E — booted app with mocked GitHub + LLM', () => {
  it('landing page renders the input form', async () => {
    const res = await fetch(`http://127.0.0.1:${appPort}/`);
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain('Grade it');
    expect(html).toContain('github.com/owner/repo');
  });

  it('submitting the pinned fixture repo runs the full pipeline to done', async () => {
    await submitViaServerAction(`https://github.com/${OWNER}/${NAME}`);
    const review = await pollDoneReview();
    expect(review.slug).toMatch(/^[A-Za-z0-9_-]{22}$/);
    const grades = JSON.parse(review.grades) as { overall: { letter: string; score: number } };
    expect(grades.overall.letter).toMatch(/^[A-F]$/);
    expect(grades.overall.score).toBeGreaterThan(0);
  });

  it('LLM summary was persisted and validated (blurb + hotspots on real tree paths)', async () => {
    const review = await pollDoneReview(5000);
    expect(review.llm_summary).not.toBeNull();
    const summary = JSON.parse(review.llm_summary ?? '{}') as { blurb?: string; hotspots?: Array<{ file: string }> };
    expect(summary.blurb).toContain('fixture repo');
    const findings = JSON.parse(review.findings) as Array<{ id: string }>;
    const treePaths = Object.keys(REPO_FILES);
    for (const h of summary.hotspots ?? []) {
      expect(treePaths).toContain(h.file); // property: hotspot file ∈ tree paths
    }
    expect(findings).toHaveLength(9);
  });

  it('/r/{slug} renders the report card with grades, hot spots and strengths', async () => {
    const review = await pollDoneReview(5000);
    const res = await fetch(`http://127.0.0.1:${appPort}/r/${review.slug}`);
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain(`${OWNER}/${NAME}`);
    expect(html).toContain('Hot spots');
    expect(html).toContain('src/index.ts');
    expect(html).toContain('ticket the outstanding work');
    expect(html).toContain('License is MIT');
    expect(html).toContain('All 9 checks');
  });

  it('/review/{id} redirects a done review to /r/{slug}', async () => {
    const review = await pollDoneReview(5000);
    const res = await fetch(`http://127.0.0.1:${appPort}/review/${review.id}`, { redirect: 'manual' });
    expect([302, 303, 307, 308]).toContain(res.status);
    expect(res.headers.get('location')).toBe(`/r/${review.slug}`);
  });

  it('generateMetadata emits OG/Twitter tags pointing at the OG route', async () => {
    const review = await pollDoneReview(5000);
    const res = await fetch(`http://127.0.0.1:${appPort}/r/${review.slug}`);
    const html = await res.text();
    const ogImage = /<meta[^>]+property="og:image"[^>]+content="([^"]+)"/.exec(html)?.[1];
    expect(ogImage).toContain(`/r/${review.slug}/opengraph-image`);
    const grades = JSON.parse(review.grades) as { overall: { letter: string } };
    expect(ogImage).toContain(`o=${grades.overall.letter}`);
  });

  it('SEO: canonical/OG/Twitter meta on public pages; robots.txt and sitemap.xml served', async () => {
    const review = await pollDoneReview(5000);
    const slug = review.slug;

    // Landing: title + description + canonical + og + twitter card.
    const home = await (await fetch(`http://127.0.0.1:${appPort}/`)).text();
    expect(home).toMatch(/<title>[^<]+<\/title>/);
    expect(home).toMatch(/<meta[^>]+name="description"[^>]+content="[^"]+"/);
    expect(home).toMatch(/<link[^>]+rel="canonical"[^>]+href="https?:\/\/[^"]+"/);
    expect(home).toMatch(/<meta[^>]+property="og:title"[^>]+content="[^"]+"/);
    expect(home).toMatch(/<meta[^>]+property="og:image"[^>]+content="https?:\/\/[^"]+"/);
    expect(home).toMatch(/<meta[^>]+name="twitter:card"[^>]+content="summary_large_image"/);

    // Share page: self canonical + absolute og:image at the OG route.
    const share = await (await fetch(`http://127.0.0.1:${appPort}/r/${slug}`)).text();
    expect(share).toMatch(new RegExp(`<link[^>]+rel="canonical"[^>]+href="https?://[^"]*/r/${slug}"`));
    const ogImage = /<meta[^>]+property="og:image"[^>]+content="([^"]+)"/.exec(share)?.[1] ?? '';
    expect(ogImage).toMatch(/^https?:\/\//);
    expect(ogImage).toContain(`/r/${slug}/opengraph-image`);
    expect(share).toMatch(/<meta[^>]+name="twitter:card"[^>]+content="summary_large_image"/);
    expect(share).toMatch(/<h1/); // semantic h1 on the indexed page

    // robots.txt: public pages crawlable; /review/ + /api/ disallowed; sitemap linked.
    const robotsRes = await fetch(`http://127.0.0.1:${appPort}/robots.txt`);
    expect(robotsRes.status).toBe(200);
    const robots = await robotsRes.text();
    expect(robots).toMatch(/User-agent: \*/i);
    expect(robots).toContain('Allow: /');
    expect(robots).toContain('Disallow: /review/');
    expect(robots).toContain('Disallow: /api/');
    expect(robots).toMatch(/Sitemap: https?:\/\//);

    // sitemap.xml: valid XML listing the landing page and this done review.
    const sitemapRes = await fetch(`http://127.0.0.1:${appPort}/sitemap.xml`);
    expect(sitemapRes.status).toBe(200);
    const sitemap = await sitemapRes.text();
    expect(sitemap).toContain('<urlset');
    expect(sitemap).toMatch(/<loc>https?:\/\/[^<]+<\/loc>/);
    expect(sitemap).toContain(`/r/${slug}</loc>`);
  });

  it('OG route returns a deterministic 1200x630 PNG', async () => {
    const review = await pollDoneReview(5000);
    const grades = JSON.parse(review.grades) as { overall: { letter: string } };
    const url = `http://127.0.0.1:${appPort}/r/${review.slug}/opengraph-image?o=${grades.overall.letter}&s=ABCD`;
    const res1 = await fetch(url);
    expect(res1.status).toBe(200);
    expect(res1.headers.get('content-type')).toBe('image/png');
    expect(res1.headers.get('cache-control')).toContain('immutable');
    const buf1 = Buffer.from(await res1.arrayBuffer());
    expect(buf1.subarray(0, 4).toString('latin1')).toBe('\x89PNG');
    // PNG IHDR: width/height at bytes 16-24
    expect(buf1.readUInt32BE(16)).toBe(1200);
    expect(buf1.readUInt32BE(20)).toBe(630);
    const res2 = await fetch(url);
    const buf2 = Buffer.from(await res2.arrayBuffer());
    expect(buf2.equals(buf1)).toBe(true); // deterministic across two fetches
  });

  it('bare OG URL (no params) still renders a valid PNG', async () => {
    const review = await pollDoneReview(5000);
    const res = await fetch(`http://127.0.0.1:${appPort}/r/${review.slug}/opengraph-image`);
    expect(res.status).toBe(200);
    const buf = Buffer.from(await res.arrayBuffer());
    expect(buf.subarray(0, 4).toString('latin1')).toBe('\x89PNG');
  });

  it('unknown slug 404s; invalid slug 404s', async () => {
    const res1 = await fetch(`http://127.0.0.1:${appPort}/r/AAAAAAAAAAAAAAAAAAAAAA`);
    expect(res1.status).toBe(404);
    const res2 = await fetch(`http://127.0.0.1:${appPort}/r/short`);
    expect(res2.status).toBe(404);
  });

  it('/api/health reports ok with the documented shape', async () => {
    const res = await fetch(`http://127.0.0.1:${appPort}/api/health`);
    const body = (await res.json()) as Record<string, unknown>;
    expect(res.status).toBe(200);
    expect(body['ok']).toBe(true);
    expect(body['status']).toBe('ok');
    expect(body['persistent']).toBe(true);
    expect(body['degraded']).toBe(false);
    expect(typeof body['cacheHits']).toBe('number');
    expect(typeof body['cacheMisses']).toBe('number');
  });

  it('cache-hit: resubmitting the same commit returns instantly with no new work', async () => {
    const healthBefore = (await (await fetch(`http://127.0.0.1:${appPort}/api/health`)).json()) as { cacheHits: number };
    const start = Date.now();
    await submitViaServerAction(`https://github.com/${OWNER}/${NAME}`);
    const elapsed = Date.now() - start;
    const healthAfter = (await (await fetch(`http://127.0.0.1:${appPort}/api/health`)).json()) as { cacheHits: number };
    expect(healthAfter.cacheHits).toBe(healthBefore.cacheHits + 1);
    expect(elapsed).toBeLessThan(1500); // release-plan v0.4: cache-hit ≤1.5s p95
  });

  it('landing page lists recent public reviews once one exists', async () => {
    const res = await fetch(`http://127.0.0.1:${appPort}/`);
    const html = (await res.text()).replaceAll('<!-- -->', ''); // drop React text separators
    expect(html).toContain('Recent public reviews');
    expect(html).toContain(`${OWNER}/${NAME}`);
  });

  it('6th review in an hour from one IP is rate-limited (exactly 5 rows)', async () => {
    const client = dbClient();
    const ip = '203.0.113.77';
    for (let i = 1; i <= 6; i++) {
      await submitViaServerAction(`https://github.com/rate-limited/repo-${i}`, ip);
    }
    await waitFor(async () => {
      const rows = await client.execute("SELECT COUNT(*) AS n FROM reviews WHERE owner = 'rate-limited'");
      return Number(rows.rows[0]?.['n']) >= 5;
    }, 30_000, 'five reviews from the rate-limited IP');
    const rows = await client.execute("SELECT COUNT(*) AS n FROM reviews WHERE owner = 'rate-limited'");
    expect(Number(rows.rows[0]?.['n'])).toBe(5); // the 6th was refused before any row
  });

  it('rate_limits stores no raw IPs', async () => {
    const client = dbClient();
    const rows = await client.execute('SELECT key FROM rate_limits');
    for (const row of rows.rows) {
      const key = String(row['key']);
      expect(key).toMatch(/^[0-9a-f]{64}$/);
    }
  });

  it('BUG 2: a failed review does not poison the cache — retry re-runs the same row', async () => {
    const client = dbClient();
    // flaky/failing-repo: the mock tarball endpoint 500s on the FIRST call only.
    flakyTarballFails = true;
    await submitViaServerAction('https://github.com/flaky/failing-repo', '203.0.113.90');
    await waitFor(async () => {
      const rows = await client.execute("SELECT status FROM reviews WHERE owner = 'flaky'");
      return (rows.rows[0]?.['status'] as string) === 'failed';
    }, 30_000, 'first attempt to fail');
    const failedRows = await client.execute("SELECT id, slug FROM reviews WHERE owner = 'flaky'");
    const failedId = Number(failedRows.rows[0]?.['id']);
    const failedSlug = String(failedRows.rows[0]?.['slug']);
    expect(failedSlug).toMatch(/^[A-Za-z0-9_-]{22}$/);

    // The failure page renders the safe error.
    const failedRes = await fetch(`http://127.0.0.1:${appPort}/review/${failedId}`);
    expect(failedRes.status).toBe(200);
    const failedHtml = await failedRes.text();
    expect(failedHtml).toContain('try again');

    // Resubmit: same row (id + slug kept), re-run to done, share page renders.
    flakyTarballFails = false;
    await submitViaServerAction('https://github.com/flaky/failing-repo', '203.0.113.90');
    await waitFor(async () => {
      const rows = await client.execute("SELECT status FROM reviews WHERE id = " + failedId);
      return (rows.rows[0]?.['status'] as string) === 'done';
    }, 30_000, 'retry to complete');
    const doneRows = await client.execute("SELECT id, slug, error FROM reviews WHERE owner = 'flaky'");
    expect(doneRows.rows).toHaveLength(1); // no duplicate row was created
    expect(Number(doneRows.rows[0]?.['id'])).toBe(failedId);
    expect(String(doneRows.rows[0]?.['slug'])).toBe(failedSlug);
    expect(doneRows.rows[0]?.['error']).toBeNull();

    const shareRes = await fetch(`http://127.0.0.1:${appPort}/r/${failedSlug}`);
    expect(shareRes.status).toBe(200);
    const shareHtml = await shareRes.text();
    expect(shareHtml).toContain('flaky/failing-repo');
  });
});
