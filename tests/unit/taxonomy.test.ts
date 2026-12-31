import { describe, expect, it } from 'vitest';
import { REVIEW_ERROR_CODES, REVIEW_ROW_ERRORS, errorCopy } from '../../src/lib/errors';

/**
 * Error taxonomy finalization (release-plan v0.4):
 * - the action error-code union and row error enum are closed sets;
 * - repo_not_found and repo_private share ONE generic message (no oracle);
 * - every code has fixed copy.
 */
describe('error taxonomy (docs/api.md §2/§4)', () => {
  it('action codes are the documented closed set', () => {
    expect([...REVIEW_ERROR_CODES].sort()).toEqual(
      [
        'invalid_url',
        'unsupported_host',
        'repo_not_found',
        'repo_private',
        'repo_too_large',
        'rate_limited',
        'github_quota',
        'internal',
      ].sort(),
    );
  });

  it('row error strings are enum-only', () => {
    expect(new Set(REVIEW_ROW_ERRORS).size).toBe(REVIEW_ROW_ERRORS.length);
    for (const code of REVIEW_ROW_ERRORS) {
      expect(code).toMatch(/^[a-z0-9_]+$/);
    }
    // Watchdog overrun code (BUG 1 fix) is part of the closed set.
    expect(REVIEW_ROW_ERRORS).toContain('stage_timeout');
    expect(REVIEW_ROW_ERRORS).toContain('stale_timeout');
  });

  it('404 and private share the same generic copy (no existence oracle)', () => {
    expect(errorCopy('repo_not_found')).toBe(errorCopy('repo_private'));
    expect(errorCopy('invalid_url')).toBe(errorCopy('unsupported_host'));
  });

  it('rate_limited copy interpolates the retry window', () => {
    expect(errorCopy('rate_limited', '12')).toBe('Rate limit reached — try again in 12 minutes.');
    expect(errorCopy('rate_limited')).toContain('Rate limit reached');
  });

  it('every action code maps to non-empty fixed copy', () => {
    for (const code of REVIEW_ERROR_CODES) {
      expect(errorCopy(code).length).toBeGreaterThan(5);
    }
  });
});
