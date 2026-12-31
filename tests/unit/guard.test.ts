import { describe, expect, it } from 'vitest';
import { parseRepoUrl } from '../../src/lib/github/guard';

/**
 * Full rejection matrix from docs/security.md §2 plus the fail-closed cases
 * the release plan calls out (169.254.x.x metadata IPs, evil.io lookalikes).
 */
const ACCEPT: string[] = [
  'https://github.com/vercel/next.js',
  'github.com/vercel/next.js',
  'https://www.github.com/o/r',
  'https://GitHub.COM/o/r',
  'https://github.com/o/r.git',
  'https://github.com/o/r/',
  'https://github.com/some-One.Repo-1/Name.X-2',
];

const REJECT: Array<[string, string]> = [
  ['http://github.com/o/r', 'unsupported_host'],
  ['ftp://github.com/o/r', 'unsupported_host'],
  ['javascript:alert(1)', 'unsupported_host'],
  ['file:///etc/passwd', 'unsupported_host'],
  ['data:text/html,hi', 'unsupported_host'],
  ['gopher://github.com/o/r', 'unsupported_host'],
  ['https://raw.githubusercontent.com/o/r', 'unsupported_host'],
  ['https://gist.github.com/o/r', 'unsupported_host'],
  ['https://github.com.evil.com/o/r', 'unsupported_host'],
  ['https://github.com.evil.io/o/r', 'unsupported_host'],
  ['https://evil.com/github.com', 'unsupported_host'],
  ['https://evil-github.com/o/r', 'unsupported_host'],
  ['https://github.com.evil.io', 'unsupported_host'],
  ['http://169.254.169.254/latest/meta-data', 'unsupported_host'],
  ['http://github.com.evil.io/o/r', 'unsupported_host'],
  ['https://xn--e1afmkfd.example/o/r', 'unsupported_host'],
  ['https://[::1]/o/r', 'unsupported_host'],
  ['https://127.0.0.1/o/r', 'unsupported_host'],
  ['https://user@github.com/o/r', 'invalid_url'],
  ['https://user:pass@github.com/o/r', 'invalid_url'],
  ['https://github.com:8443/o/r', 'invalid_url'],
  ['https://github.com/o/r?x=1', 'invalid_url'],
  ['https://github.com/o/r#frag', 'invalid_url'],
  ['https://github.com/o/r/tree/main', 'invalid_url'],
  ['https://github.com/o/r/issues/1', 'invalid_url'],
  // ——— extended matrix (security review 2026-12, attack #2) ———
  ['https://xn--gthub-bva.com/o/r', 'unsupported_host'], // punycode lookalike
  ['https://gíthub.com/o/r', 'unsupported_host'], // unicode lookalike host
  ['https://github.com\\evil.com/o/r', 'invalid_url'], // backslash → extra path segments
  ['https://github.com/o%2Fr', 'invalid_url'], // %2F in owner/repo
  ['https://github.com/o%2e%2e/r', 'invalid_url'], // percent-encoded dot-dot
  ['https://github.com/o/r%2e%2e', 'invalid_url'], // percent-encoded dot-dot (repo)
  ['https://github.com@evil.com/o/r', 'unsupported_host'], // at-sign host confusion
  ['https://github.com%2Fevil.com/o/r', 'unsupported_host'], // encoded char in host → parser rejects, retry misparses
  ['https://github.com/\0evil/r', 'invalid_url'], // NUL byte in path
  ['https://github.com/a b/r', 'invalid_url'], // space in owner
  ['https://GitHub.COM.evil.io/o/r', 'unsupported_host'], // case+suffix combo
  ['https://github.com/o/r/pulls', 'invalid_url'],
  ['https://github.com/../o', 'invalid_url'],
  ['https://github.com/o%2e%2e/r', 'invalid_url'],
  ['https://github.com/%2e%2e/r', 'invalid_url'],
  ['https://github.com/.git/r', 'invalid_url'],
  ['https://github.com/o/.git', 'invalid_url'],
  ['https://github.com/o/r/.git', 'invalid_url'],
  ['https://github.com//r', 'invalid_url'],
  ['https://github.com/o//', 'invalid_url'],
  ['https://github.com/o', 'invalid_url'],
  ['https://github.com/', 'invalid_url'],
  ['', 'invalid_url'],
  ['   ', 'invalid_url'],
  ['a'.repeat(301), 'invalid_url'],
  ['https://github.com/' + 'a'.repeat(40) + '/r', 'invalid_url'],
  ['https://github.com/o/' + 'a'.repeat(101), 'invalid_url'],
];

describe('parseRepoUrl — security.md §2 matrix', () => {
  it.each(ACCEPT.map((u) => [u] as const))('accepts %j', (input) => {
    const result = parseRepoUrl(input);
    expect(result.ok, `${input} should be accepted`).toBe(true);
    if (result.ok) {
      expect(result.owner).toMatch(/^[A-Za-z0-9_.-]+$/);
      expect(result.name).not.toContain('.git');
      expect(result.canonicalUrl).toBe(`https://github.com/${result.owner}/${result.name}`);
    }
  });

  it.each(REJECT.map(([u, code]) => [u, code] as const))('rejects %j with %s', (input, code) => {
    const result = parseRepoUrl(input);
    expect(result, `${input} should be rejected`).toEqual({ ok: false, code });
  });

  it('preserves owner case but lowercases nothing in the path', () => {
    const result = parseRepoUrl('https://GitHub.COM/SomeOwner/SomeRepo');
    expect(result).toMatchObject({ ok: true, owner: 'SomeOwner', name: 'SomeRepo' });
  });

  it('canonicalizes the URL', () => {
    const result = parseRepoUrl('github.com/vercel/next.js');
    expect(result.ok && result.canonicalUrl).toBe('https://github.com/vercel/next.js');
  });

  // Normalizations that are benign-by-construction: they can only ever
  // resolve to github.com itself with a charset-checked owner/name (security
  // review 2026-12 attack #2 — documented, fail-safe by the host allowlist).
  it('normalizes benign shapes to a safe github.com owner/name', () => {
    const defaultPort = parseRepoUrl('https://github.com:443/o/r');
    expect(defaultPort).toMatchObject({ ok: true, owner: 'o', name: 'r' }); // :443 stripped (same origin)
    const protoRelative = parseRepoUrl('//github.com/o/r');
    expect(protoRelative).toMatchObject({ ok: true, owner: 'o', name: 'r' }); // https:// prepended
    const crlf = parseRepoUrl('https://github.com/o\r\n/r');
    expect(crlf).toMatchObject({ ok: true, owner: 'o', name: 'r' }); // WHATWG strips CR/LF
    // Dot-dot paths are resolved by the URL parser into a legal 2-segment
    // path — still host-allowlisted and charset-checked, so GitHub's 404 →
    // the same generic error (no oracle).
    const dotdot = parseRepoUrl('https://github.com/../etc/passwd');
    expect(dotdot).toMatchObject({ ok: true, owner: 'etc', name: 'passwd' });
  });
});
