import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  getRepoMeta,
  getHeadSha,
  getTarballStream,
  quotaRemaining,
  RepoAccessError,
} from '../../src/lib/github/client';
import { resetConfigCache } from '../../src/lib/config';

const REAL_FETCH = globalThis.fetch;

type FetchCall = { url: string; init?: RequestInit };

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'x-ratelimit-remaining': '4990', ...headers },
  });
}

/** Install a scripted fetch mock; each entry is a handler over the call log. */
function mockFetch(handler: (call: FetchCall, index: number) => Response | Promise<Response>): FetchCall[] {
  const calls: FetchCall[] = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    calls.push({ url, init });
    return await handler({ url, init }, calls.length - 1);
  }) as typeof fetch;
  return calls;
}

beforeEach(() => {
  resetConfigCache();
  process.env.GH_TOKEN = 'test-token';
  process.env.GH_API_BASE = 'https://api.github.com';
  resetConfigCache();
});

afterEach(() => {
  globalThis.fetch = REAL_FETCH;
  resetConfigCache();
  vi.restoreAllMocks();
});

const META_BODY = {
  full_name: 'owner/repo',
  default_branch: 'main',
  pushed_at: '2026-06-01T00:00:00Z',
  created_at: '2025-01-01T00:00:00Z',
  language: 'TypeScript',
  stargazers_count: 42,
  size: 300,
  archived: false,
  private: false,
  license: { spdx_id: 'MIT' },
};

describe('getRepoMeta', () => {
  it('fetches the repos endpoint with auth headers and whitelists fields', async () => {
    const calls = mockFetch(() => jsonResponse(META_BODY));
    const meta = await getRepoMeta('owner', 'repo');

    expect(meta.fullName).toBe('owner/repo');
    expect(meta.licenseSpdx).toBe('MIT');
    expect(meta.sizeKb).toBe(300);
    expect(calls[0]?.init?.headers).toMatchObject({
      Authorization: 'Bearer test-token',
      'X-GitHub-Api-Version': '2022-11-28',
    });
    expect(calls[0]?.init?.redirect).toBe('manual');
  });

  it('getHeadSha returns the full 40-char sha of the default branch', async () => {
    mockFetch(() => jsonResponse([{ sha: 'a'.repeat(40) }]));
    const sha = await getHeadSha('owner', 'repo', 'main');
    expect(sha).toBe('a'.repeat(40));
  });

  it('404 and private produce the SAME RepoAccessError (no existence oracle)', async () => {
    mockFetch(() => jsonResponse({}, 404));
    await expect(getRepoMeta('owner', 'ghost')).rejects.toBeInstanceOf(RepoAccessError);

    mockFetch(() => jsonResponse({ ...META_BODY, private: true }));
    await expect(getRepoMeta('owner', 'secret')).rejects.toBeInstanceOf(RepoAccessError);
  });

  it('a redirect response fails closed', async () => {
    mockFetch(() => new Response(null, { status: 302, headers: { location: 'https://evil.example/x' } }));
    await expect(getRepoMeta('owner', 'repo')).rejects.toThrow('github_meta_status_302');
  });

  it('retries 5xx responses (never 4xx) and tracks quota remaining', async () => {
    let metaCalls = 0;
    mockFetch(() => {
      metaCalls += 1;
      if (metaCalls <= 2) return jsonResponse({ message: 'boom' }, 500);
      return jsonResponse(META_BODY);
    });
    const meta = await getRepoMeta('owner', 'repo');
    expect(meta.fullName).toBe('owner/repo');
    expect(metaCalls).toBe(3); // two 500s + one success
    expect(quotaRemaining()).toBe(4990);
  });
});

describe('getTarballStream', () => {
  it('returns the response body for a 200', async () => {
    const body = Buffer.from('tarball-bytes');
    mockFetch(() => new Response(body, { status: 200 }));
    const { status } = await getTarballStream('owner', 'repo', 'main');
    expect(status).toBe(200);
  });

  it('follows only github.com/codeload.github.com redirects (docs/security.md §3)', async () => {
    let hop = 0;
    const body = Buffer.from('real-tar');
    mockFetch((call) => {
      hop += 1;
      if (hop === 1) {
        return new Response(null, { status: 302, headers: { location: 'https://codeload.github.com/o/r/tar.gz/main' } });
      }
      expect(call.url).toBe('https://codeload.github.com/o/r/tar.gz/main');
      return new Response(body, { status: 200 });
    });
    const result = await getTarballStream('owner', 'repo', 'main');
    const text = await result.body.getReader().read();
    expect(new TextDecoder().decode(text.value)).toBe('real-tar');
  });

  it('aborts redirects to foreign hosts', async () => {
    mockFetch(() => new Response(null, { status: 302, headers: { location: 'https://evil.example/tar.gz' } }));
    await expect(getTarballStream('owner', 'repo', 'main')).rejects.toThrow('tarball_redirect_forbidden');
  });

  it('404 on the tarball endpoint is the same no-oracle error', async () => {
    mockFetch(() => jsonResponse({}, 404));
    await expect(getTarballStream('owner', 'ghost', 'main')).rejects.toBeInstanceOf(RepoAccessError);
  });
});
