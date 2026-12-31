import { getAppConfig } from '../config';
import type { RepoMeta } from '../checks/types';

/**
 * lib/github/client.ts — the ONLY fetch surface in the app (docs/security.md
 * §2/§3). Accepts only guard-validated (owner, name) pairs; never raw URLs.
 */

/** 404 and private both surface as this (no existence oracle). */
export class RepoAccessError extends Error {
  constructor() {
    super('repository_not_found_or_private');
    this.name = 'RepoAccessError';
  }
}

export class GithubQuotaError extends Error {
  constructor() {
    super('github_quota_exhausted');
    this.name = 'GithubQuotaError';
  }
}

export class TarballTooLargeError extends Error {
  constructor() {
    super('tarball_too_large');
    this.name = 'TarballTooLargeError';
  }
}

/** security.md §3: process-level quota guard — refuse reviews when <50 points remain. */
const QUOTA_FLOOR = 50;
const memo = globalThis as unknown as { __vibecheckQuotaRemaining?: number | null };

export function quotaRemaining(): number | null {
  return memo.__vibecheckQuotaRemaining ?? null;
}

function checkQuota(): void {
  const remaining = quotaRemaining();
  if (remaining !== null && remaining < QUOTA_FLOOR) throw new GithubQuotaError();
}

function noteQuota(response: Response): void {
  const header = response.headers.get('x-ratelimit-remaining');
  if (header !== null) {
    const parsed = Number(header);
    if (Number.isFinite(parsed)) memo.__vibecheckQuotaRemaining = parsed;
  }
}

function githubHeaders(token: string): HeadersInit {
  return {
    Authorization: `Bearer ${token}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'vibecheck',
  };
}

function withTimeout(ms: number, controller: AbortController): NodeJS.Timeout {
  const timer = setTimeout(() => controller.abort(new Error('timeout')), ms);
  return timer;
}

async function fetchWithRetries(
  url: string,
  init: RequestInit,
  opts: { timeoutMs: number; maxRetries: number },
): Promise<Response> {
  let lastError: unknown = null;
  for (let attempt = 0; attempt <= opts.maxRetries; attempt++) {
    const controller = new AbortController();
    const timer = withTimeout(opts.timeoutMs, controller);
    try {
      const response = await fetch(url, { ...init, signal: controller.signal, redirect: 'manual' });
      // Retry 5xx only; 4xx is terminal (docs/security.md §3).
      if (response.status >= 500 && attempt < opts.maxRetries) {
        lastError = new Error(`github_5xx_${response.status}`);
        await response.body?.cancel();
        continue;
      }
      return response;
    } catch (err) {
      // Network/abort errors: retry with backoff, then rethrow.
      lastError = err;
      if (attempt < opts.maxRetries) {
        await new Promise((r) => setTimeout(r, 250 * 2 ** attempt));
        continue;
      }
      throw lastError instanceof Error && lastError.message === 'timeout'
        ? new Error('github_timeout')
        : lastError;
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastError instanceof Error ? lastError : new Error('github_fetch_failed');
}

interface RawRepoPayload {
  full_name?: unknown;
  default_branch?: unknown;
  pushed_at?: unknown;
  created_at?: unknown;
  language?: unknown;
  stargazers_count?: unknown;
  size?: unknown;
  archived?: unknown;
  private?: unknown;
  license?: { spdx_id?: unknown } | null;
}

export interface RepoMetaWithSha {
  meta: RepoMeta;
  headSha: string;
}

export async function getRepoMeta(owner: string, name: string): Promise<RepoMeta> {
  const cfg = getAppConfig();
  if (!cfg.ghToken) throw new Error('github_token_missing');
  checkQuota();

  const base = cfg.ghApiBase.replace(/\/+$/, '');
  const response = await fetchWithRetries(
    `${base}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`,
    { headers: githubHeaders(cfg.ghToken) },
    { timeoutMs: 10_000, maxRetries: 2 },
  );
  noteQuota(response);

  if (response.status === 404 || response.status === 403 || response.status === 401) {
    throw new RepoAccessError();
  }
  if (response.status >= 300) {
    // Redirects fail closed (redirect: 'manual' — security.md §2.2).
    throw new Error(`github_meta_status_${response.status}`);
  }

  const raw = (await response.json()) as RawRepoPayload;
  // security.md §3: field whitelist; the rest of the payload is discarded here.
  if (raw.private === true) throw new RepoAccessError();

  const defaultBranch = typeof raw.default_branch === 'string' ? raw.default_branch : 'main';
  const meta: RepoMeta = {
    fullName: typeof raw.full_name === 'string' ? raw.full_name : `${owner}/${name}`,
    defaultBranch,
    pushedAt: typeof raw.pushed_at === 'string' ? raw.pushed_at : new Date(0).toISOString(),
    createdAt: typeof raw.created_at === 'string' ? raw.created_at : new Date(0).toISOString(),
    language: typeof raw.language === 'string' ? raw.language : null,
    stars: typeof raw.stargazers_count === 'number' ? raw.stargazers_count : 0,
    sizeKb: typeof raw.size === 'number' ? raw.size : 0,
    archived: raw.archived === true,
    isPrivate: raw.private === true,
    licenseSpdx: typeof raw.license?.spdx_id === 'string' ? raw.license.spdx_id : null,
  };
  return meta;
}

/** Full 40-char head sha of `ref` (docs/data-model.md §2). */
export async function getHeadSha(owner: string, name: string, ref: string): Promise<string> {
  const cfg = getAppConfig();
  if (!cfg.ghToken) throw new Error('github_token_missing');
  checkQuota();
  const base = cfg.ghApiBase.replace(/\/+$/, '');
  const response = await fetchWithRetries(
    `${base}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/commits/${encodeURIComponent(ref)}?per_page=1`,
    { headers: githubHeaders(cfg.ghToken) },
    { timeoutMs: 10_000, maxRetries: 2 },
  );
  noteQuota(response);
  if (response.status === 404 || response.status === 403 || response.status === 401) {
    throw new RepoAccessError();
  }
  if (!response.ok) throw new Error(`github_commits_status_${response.status}`);
  const raw = (await response.json()) as unknown;
  const sha = Array.isArray(raw) && typeof raw[0] === 'object' && raw[0] !== null
    ? (raw[0] as { sha?: unknown }).sha
    : (raw as { sha?: unknown })?.sha;
  if (typeof sha !== 'string' || !/^[0-9a-f]{40}$/.test(sha)) throw new Error('github_head_sha_missing');
  return sha;
}

/**
 * Hosts allowed on the tarball redirect chain (docs/security.md §3).
 * `GH_REDIRECT_ALLOW_HOSTS` (comma-separated) may extend this — a server-env
 * override for local/integration mocks; user input never reaches it.
 */
function tarballRedirectHosts(): Set<string> {
  const hosts = new Set(['github.com', 'www.github.com', 'api.github.com', 'codeload.github.com']);
  const extra = process.env.GH_REDIRECT_ALLOW_HOSTS ?? '';
  for (const raw of extra.split(',')) {
    const host = raw.trim().toLowerCase();
    if (host) hosts.add(host);
  }
  return hosts;
}

const MAX_REDIRECTS = 3;

export interface TarballResponse {
  body: ReadableStream<Uint8Array>;
  status: number;
  contentType: string | null;
  contentEncoding: string | null;
}

export async function getTarballStream(owner: string, name: string, ref: string): Promise<TarballResponse> {
  const cfg = getAppConfig();
  if (!cfg.ghToken) throw new Error('github_token_missing');
  checkQuota();

  const allowedHosts = tarballRedirectHosts();
  const base = cfg.ghApiBase.replace(/\/+$/, '');
  let url = `${base}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/tarball/${encodeURIComponent(ref)}`;

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const controller = new AbortController();
    // connect timeout 10s; total 30s enforced by the consumer's read loop too.
    const connectTimer = withTimeout(10_000, controller);
    const totalTimer = withTimeout(30_000, controller);
    let response: Response;
    try {
      response = await fetch(url, {
        // identity: the payload is already a gzip FILE — never ask for a
        // transport encoding on top, so the body shape stays unambiguous.
        headers: { ...githubHeaders(cfg.ghToken), 'Accept-Encoding': 'identity' },
        redirect: 'manual',
        signal: controller.signal,
      });
    } catch (err) {
      throw err instanceof Error && err.message === 'timeout' ? new Error('tarball_timeout') : err;
    } finally {
      clearTimeout(connectTimer);
    }
    clearTimeout(totalTimer);

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location');
      await response.body?.cancel();
      if (!location) throw new Error('tarball_redirect_missing');
      const next = new URL(location, url);
      if (!allowedHosts.has(next.hostname)) throw new Error('tarball_redirect_forbidden');
      url = next.toString();
      continue;
    }
    noteQuota(response);
    if (response.status === 404 || response.status === 403 || response.status === 401) {
      throw new RepoAccessError();
    }
    if (response.status !== 200 || !response.body) {
      throw new Error(`tarball_status_${response.status}`);
    }
    return {
      body: response.body,
      status: response.status,
      contentType: response.headers.get('content-type'),
      contentEncoding: response.headers.get('content-encoding'),
    };
  }
  throw new Error('tarball_redirect_loop');
}
