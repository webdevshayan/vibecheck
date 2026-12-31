import { randomBytes } from 'node:crypto';

/**
 * docs/data-model.md §3 — slug = base64url(16 random bytes) → 22 chars,
 * 128 bits of entropy, URL-safe, no padding. Never Math.random.
 */
export function generateSlug(): string {
  return randomBytes(16).toString('base64url');
}

/** Slugs are 22 chars of [A-Za-z0-9_-]. Anything else is not a slug. */
export function isValidSlug(slug: string): boolean {
  return /^[A-Za-z0-9_-]{22}$/.test(slug);
}
