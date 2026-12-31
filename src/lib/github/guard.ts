/**
 * lib/github/guard.ts — the SSRF gate (docs/security.md §2).
 *
 * The ONLY place a user-supplied URL is ever parsed. Everything downstream
 * receives the validated (owner, name) pair — raw URLs are never fetched.
 */

export type GuardErrorCode = 'invalid_url' | 'unsupported_host';

export type GuardResult =
  | { ok: true; owner: string; name: string; canonicalUrl: string }
  | { ok: false; code: GuardErrorCode };

const OWNER_NAME_RE = /^[A-Za-z0-9_.-]+$/;
const PATH_RE = /^\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/;

const MAX_INPUT_CHARS = 300;
const MAX_OWNER_CHARS = 39; // GitHub's own limit
const MAX_NAME_CHARS = 100;

function invalid(): GuardResult {
  return { ok: false, code: 'invalid_url' };
}

function unsupported(): GuardResult {
  return { ok: false, code: 'unsupported_host' };
}

function validPart(part: string, max: number): boolean {
  return (
    part.length > 0 &&
    part.length <= max &&
    part !== '.' &&
    part !== '..' &&
    part !== '.git' &&
    OWNER_NAME_RE.test(part)
  );
}

export function parseRepoUrl(input: string): GuardResult {
  if (typeof input !== 'string') return invalid();
  const trimmed = input.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_INPUT_CHARS) return invalid();

  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    try {
      url = new URL(`https://${trimmed}`);
    } catch {
      return invalid();
    }
  }

  // 1. Scheme: never trust an embedded scheme; only https survives.
  if (url.protocol !== 'https:') return unsupported();

  // 2. Host allowlist, exact match (hostname is already lowercased by the parser).
  const host = url.hostname;
  if (host !== 'github.com' && host !== 'www.github.com') return unsupported();
  if (url.username !== '' || url.password !== '') return invalid(); // userinfo
  if (url.port !== '') return invalid(); // blocks github.com:8443-style confusion
  if (url.search !== '' || url.hash !== '') return invalid(); // query/fragment

  // 3. Path shape: bare owner/repo only (optionally with a single trailing slash).
  let pathname = url.pathname;
  if (pathname.length > 1 && pathname.endsWith('/')) pathname = pathname.slice(0, -1);
  const match = PATH_RE.exec(pathname);
  if (!match) return invalid();

  const owner = match[1] ?? '';
  let name = match[2] ?? '';
  // Strip a single optional trailing .git (docs/security.md §2.3).
  if (name.endsWith('.git')) name = name.slice(0, -'.git'.length);

  if (!validPart(owner, MAX_OWNER_CHARS)) return invalid();
  if (!validPart(name, MAX_NAME_CHARS)) return invalid();

  return { ok: true, owner, name, canonicalUrl: `https://github.com/${owner}/${name}` };
}
