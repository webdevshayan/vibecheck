/**
 * Error taxonomy (docs/api.md §2/§4). Fixed copy, no exception text ever leaks.
 */

export const REVIEW_ERROR_CODES = [
  'invalid_url',
  'unsupported_host',
  'repo_not_found',
  'repo_private',
  'repo_too_large',
  'rate_limited',
  'github_quota',
  'internal',
] as const;

export type ReviewErrorCode = (typeof REVIEW_ERROR_CODES)[number];

export const REVIEW_ROW_ERRORS = [
  'tarball_too_large',
  'tarball_corrupt',
  'decompression_bomb',
  'llm_unavailable',
  'github_404',
  'rate_limited',
  'github_quota',
  'internal',
  'stale_timeout',
  'stage_timeout',
] as const;

export type ReviewRowError = (typeof REVIEW_ROW_ERRORS)[number];

/** Fixed user-visible copy (api.md §4). repo_not_found and repo_private share one message (no existence oracle). */
export function errorCopy(code: ReviewErrorCode, detail?: string): string {
  switch (code) {
    case 'invalid_url':
    case 'unsupported_host':
      return 'Only github.com repository URLs are supported.';
    case 'repo_not_found':
    case 'repo_private':
      return 'Repository not found or private.';
    case 'repo_too_large':
      return 'This repo is too large to grade right now (>50MB).';
    case 'rate_limited':
      return `Rate limit reached — try again in ${detail ?? 'a few'} minutes.`;
    case 'github_quota':
      return 'GitHub rate limit reached — try again later.';
    case 'internal':
      return 'Something went wrong on our side. Please try again.';
  }
}

/** Fixed user-visible copy for row error strings (the closed REVIEW_ROW_ERRORS set). */
export function rowErrorCopy(code: ReviewRowError): string {
  switch (code) {
    case 'github_404':
      return errorCopy('repo_not_found');
    case 'tarball_too_large':
    case 'decompression_bomb':
      return errorCopy('repo_too_large');
    case 'tarball_corrupt':
      return 'The repository archive could not be read. Please try again.';
    case 'stage_timeout':
    case 'stale_timeout':
      return 'The review took too long and was stopped. Please try again.';
    case 'llm_unavailable':
      return errorCopy('internal');
    case 'rate_limited':
      return errorCopy('rate_limited');
    case 'github_quota':
      return errorCopy('github_quota');
    case 'internal':
      return errorCopy('internal');
  }
}
