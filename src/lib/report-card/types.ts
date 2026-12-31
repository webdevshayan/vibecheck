/**
 * lib/report-card/types.ts — canonical shapes for the whole grading pipeline.
 *
 * This module (types.ts + letters.ts + engine.ts + hotspots.ts + strengths.ts)
 * is ZERO-DEPENDENCY by contract (docs/architecture.md §3): no imports from
 * other lib/ dirs, the app, or any npm package, so the identical directory can
 * be vendored into sibling projects (Beacon). Guarded by an ESLint
 * `no-restricted-imports` rule and tests/unit/engine-module-graph.test.ts.
 */

export type GradeLetter = 'A' | 'B' | 'C' | 'D' | 'E' | 'F';

export type SubGradeKey = 'security' | 'tests' | 'docs' | 'architecture';

export const SUB_GRADE_KEYS: readonly SubGradeKey[] = ['security', 'tests', 'docs', 'architecture'];

export type CheckId =
  | 'tests-presence'
  | 'ci-workflow'
  | 'readme-quality'
  | 'license'
  | 'gitignore'
  | 'dependency-health'
  | 'todo-count'
  | 'largest-files'
  | 'commit-recency';

export interface Hotspot {
  file: string;
  line?: number;
  message: string;
  fix: string;
}

/** docs/checks.md — every check returns this exact shape. */
export interface CheckResult {
  id: CheckId;
  /** 0–100 integer. */
  score: number;
  /** Which sub-grades this score feeds. */
  subGrades: SubGradeKey[];
  /** Display weight of this check within its primary sub-grade (see §11). */
  weight: number;
  /** Check-specific structured evidence (feeds LLM + UI). Never file contents. */
  detail: Record<string, unknown>;
  hotspots?: Hotspot[];
}

/** docs/checks.md §12 — a check may bail out as N/A instead of scoring. */
export interface NaCheckResult {
  id: CheckId;
  na: true;
  reason: string;
  subGrades: SubGradeKey[];
}

export type AnyCheckResult = CheckResult | NaCheckResult;

export function isNa(result: AnyCheckResult): result is NaCheckResult {
  return (result as NaCheckResult).na === true;
}

export interface GradedScore {
  score: number;
  letter: GradeLetter;
}

export interface ReportCard {
  overall: GradedScore;
  security: GradedScore;
  tests: GradedScore;
  docs: GradedScore;
  architecture: GradedScore;
}

/** One findings-table row on the rendered card. */
export interface CheckRow {
  id: CheckId;
  score: number | null;
  letter: GradeLetter | null;
  na: boolean;
  reason?: string;
}

export interface ReportCardOutput {
  /** null only in the degenerate all-N/A case. */
  grades: ReportCard | null;
  checkRows: CheckRow[];
}
