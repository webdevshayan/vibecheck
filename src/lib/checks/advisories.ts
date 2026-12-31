/**
 * lib/checks/advisories.ts — bundled, STATIC advisory list (docs/checks.md C6).
 * Never a network call: notoriously deprecated/renamed/vulnerable packages with
 * a one-line reason and a concrete fix. `maxVersion` marks "vulnerable below
 * this version" advisories — only applied when the version is parseable.
 */
export interface Advisory {
  pkg: string;
  reason: string;
  fix: string;
  /** Advisory only applies to versions strictly below this semver. */
  maxVersion?: [number, number, number];
}

export const ADVISORIES: readonly Advisory[] = [
  { pkg: 'left-pad', reason: 'deprecated — long built into npm itself', fix: 'use String.prototype.padStart' },
  { pkg: 'event-stream', reason: 'compromised in 2018 (malicious code injected)', fix: 'remove; use streams directly' },
  { pkg: 'request', reason: 'deprecated and unmaintained', fix: 'migrate to native fetch' },
  { pkg: 'node-uuid', reason: 'deprecated/renamed years ago', fix: 'use crypto.randomUUID()' },
  { pkg: 'colors', reason: 'v1.4+ shipped protestware; project frozen', fix: 'use picocolors' },
  { pkg: 'faker', reason: 'renamed upstream', fix: 'migrate to @faker-js/faker' },
  { pkg: 'tslint', reason: 'deprecated', fix: 'migrate to eslint' },
  { pkg: 'istanbul', reason: 'deprecated coverage tooling', fix: 'migrate to nyc' },
  {
    pkg: 'crypto-js',
    reason: 'CVE-2023-46233 (weak PBKDF2 default)',
    fix: 'upgrade to crypto-js ≥4.2.0 or use node:crypto',
    maxVersion: [4, 2, 0],
  },
  {
    pkg: 'lodash',
    reason: 'prototype-pollution advisory series',
    fix: 'upgrade to lodash ≥4.17.21',
    maxVersion: [4, 17, 21],
  },
  { pkg: 'moment', reason: 'deprecated/legacy', fix: 'migrate to dayjs or date-fns' },
  { pkg: 'querystring', reason: 'legacy module', fix: 'use URLSearchParams' },
  { pkg: 'glob', reason: 'pre-v9 is legacy', fix: 'upgrade to glob ≥9', maxVersion: [9, 0, 0] },
  { pkg: 'rimraf', reason: 'pre-v4 is legacy', fix: 'use fs.rm / fs.rmSync', maxVersion: [4, 0, 0] },
] as const;
