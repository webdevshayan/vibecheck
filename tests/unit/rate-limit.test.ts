import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { consumeRateLimit, ipFromHeaders, rateLimitKey, releaseSlot, tryAcquireSlot } from '../../src/lib/db/rate-limit';
import { resetConfigCache, getAppConfig } from '../../src/lib/config';
import { resetDbCache, ensureSchema, getLibsqlClient } from '../../src/lib/db/client';

let workDir: string;

beforeEach(() => {
  workDir = mkdtempSync(join(tmpdir(), 'vibecheck-rl-'));
  process.env.DATABASE_URL = `file:${join(workDir, 'rl.db')}`;
  process.env.RATE_LIMIT_PER_HOUR = '5';
  process.env.RATE_LIMIT_SALT = 'test-salt';
  delete process.env.VERCEL;
  resetConfigCache();
  resetDbCache();
});

afterEach(() => {
  resetDbCache();
  resetConfigCache();
  rmSync(workDir, { recursive: true, force: true });
});

describe('consumeRateLimit — 5 reviews/hour/IP (docs/security.md §4)', () => {
  it('allows exactly 5 consumes in an hour; the 6th is rejected', async () => {
    await ensureSchema();
    const results = [];
    for (let i = 0; i < 7; i++) {
      results.push(await consumeRateLimit('1.2.3.4'));
    }
    expect(results.slice(0, 5).map((r) => r.allowed)).toEqual([true, true, true, true, true]);
    expect(results[5]?.allowed).toBe(false);
    expect(results[6]?.allowed).toBe(false);
    expect(results[5]?.count).toBe(6);
    expect(results[5]?.retryAfterMinutes).toBeGreaterThan(0);
  });

  it('keys are per-IP: a second IP is unaffected', async () => {
    await ensureSchema();
    for (let i = 0; i < 5; i++) await consumeRateLimit('1.2.3.4');
    const other = await consumeRateLimit('5.6.7.8');
    expect(other.allowed).toBe(true);
  });

  it('is atomic under 10 concurrent submissions — exactly 5 accepted', async () => {
    await ensureSchema();
    const outcomes = await Promise.all(Array.from({ length: 10 }, () => consumeRateLimit('9.9.9.9')));
    const accepted = outcomes.filter((o) => o.allowed).length;
    expect(accepted).toBe(5);
    const counts = outcomes.map((o) => o.count).sort((a, b) => a - b);
    expect(counts).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]); // no lost updates
  });

  it('stores no raw IPs — keys are sha256 hex of ip+salt', async () => {
    await ensureSchema();
    await consumeRateLimit('203.0.113.7');
    const client = getLibsqlClient();
    const rows = await client.execute('SELECT key FROM rate_limits');
    const stored = String(rows.rows[0]?.['key']);
    expect(stored).toMatch(/^[0-9a-f]{64}$/);
    expect(stored).not.toContain('203.0.113.7');

    const key1 = rateLimitKey('203.0.113.7');
    expect(key1).toBe(stored);
  });

  it('rotates the salt daily in production so history cannot be reassembled', async () => {
    await ensureSchema();
    process.env.VERCEL = '1';
    Reflect.set(process.env, 'NODE_ENV', 'production');
    resetConfigCache();
    expect(getAppConfig().isProduction).toBe(true);
    const keyToday = rateLimitKey('203.0.113.7');
    process.env.VERCEL = undefined;
    Reflect.set(process.env, 'NODE_ENV', 'test');
    resetConfigCache();
    const keyDev = rateLimitKey('203.0.113.7');
    expect(keyToday).not.toBe(keyDev); // prod salt includes the UTC date
  });
});

describe('concurrency semaphore (≤3 running per IP)', () => {
  it('admits 3, refuses the 4th, releases correctly', () => {
    expect(tryAcquireSlot('k')).toBe(true);
    expect(tryAcquireSlot('k')).toBe(true);
    expect(tryAcquireSlot('k')).toBe(true);
    expect(tryAcquireSlot('k')).toBe(false);
    releaseSlot('k');
    expect(tryAcquireSlot('k')).toBe(true);
    releaseSlot('k');
    releaseSlot('k');
    releaseSlot('k');
    expect(tryAcquireSlot('k')).toBe(true); // fully released
  });
});

describe('ipFromHeaders — first proxy hop only', () => {
  it('prefers the first x-forwarded-for entry, falls back to x-real-ip, then unknown', () => {
    expect(ipFromHeaders(new Headers({ 'x-forwarded-for': '198.51.100.9, 10.0.0.1' }))).toBe('198.51.100.9');
    expect(ipFromHeaders(new Headers({ 'x-real-ip': '198.51.100.9' }))).toBe('198.51.100.9');
    expect(ipFromHeaders(new Headers())).toBe('unknown');
    expect(ipFromHeaders(new Headers({ 'x-forwarded-for': '  ,  10.0.0.2' }))).toBe('10.0.0.2');
  });

  // Security review 2026-12, attack #1: the rate-limit key must be derived
  // from the platform-controlled header when present, so client-supplied
  // x-forwarded-for / x-real-ip cannot mint fresh windows on Vercel.
  it('prefers x-vercel-forwarded-for (edge-set, unspoofable) over client headers', () => {
    expect(
      ipFromHeaders(
        new Headers({
          'x-vercel-forwarded-for': '198.51.100.9',
          'x-forwarded-for': '6.6.6.6',
          'x-real-ip': '7.7.7.7',
        }),
      ),
    ).toBe('198.51.100.9');
    expect(ipFromHeaders(new Headers({ 'x-vercel-forwarded-for': '198.51.100.9, 10.0.0.1' }))).toBe('198.51.100.9');
    // absent → the documented fallback chain still applies
    expect(
      ipFromHeaders(new Headers({ 'x-forwarded-for': '6.6.6.6', 'x-real-ip': '7.7.7.7' })),
    ).toBe('6.6.6.6');
  });

  it('never reads the RFC 7239 Forwarded header (purely client-controlled)', () => {
    const h = new Headers({ Forwarded: 'for=9.9.9.9;host=evil' });
    expect(ipFromHeaders(h)).toBe('unknown');
  });
});
