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
});
