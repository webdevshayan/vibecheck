/**
 * lib/checks/types.ts — input contract shared by all 9 checks (docs/checks.md).
 * Result shapes are re-exported from the pure report-card module; this file
 * only adds the tree/meta inputs.
 */

export type {
  AnyCheckResult,
  CheckId,
  CheckResult,
  GradedScore,
  GradeLetter,
  Hotspot,
  NaCheckResult,
  ReportCard,
  SubGradeKey,
} from '../report-card/types';

/** One file in the extracted tarball. `text` is decoded only for text-allowlisted extensions ≤512KB. */
export interface TreeEntry {
  bytes: number;
  text?: string;
  lines?: number;
}

/** Map of path (repo-root relative, GitHub's tarball prefix stripped) → entry. */
export type RepoTree = Record<string, TreeEntry>;

/** Whitelisted GitHub API metadata (security.md §3) — everything else is discarded. */
export interface RepoMeta {
  fullName: string;
  defaultBranch: string;
  pushedAt: string;
  createdAt: string;
  language: string | null;
  stars: number;
  /** Repository size in KB, straight from the API. */
  sizeKb: number;
  archived: boolean;
  isPrivate: boolean;
  /** `license.spdx_id` from the API (e.g. "MIT", "NOASSERTION", null). */
  licenseSpdx: string | null;
}
