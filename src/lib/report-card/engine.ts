import { scoreToLetter } from './letters';
import { isNa, type AnyCheckResult, type CheckId, type CheckRow, type GradedScore, type ReportCard, type ReportCardOutput, type SubGradeKey } from './types';

/**
 * lib/report-card/engine.ts — PURE, ZERO-DEP (docs/architecture.md §3).
 * Structured findings in → grades + letters out. No I/O, no clock, no env.
 */

/**
 * docs/checks.md §11 — weights within sub-grades. A check contributing to two
 * sub-grades uses the same raw score in both; sub-grades are computed
 * independently. N/A checks drop out and remaining weights renormalize.
 */
export const SUBGRADE_WEIGHTS: Record<SubGradeKey, ReadonlyArray<readonly [CheckId, number]>> = {
  security: [
    ['license', 0.25],
    ['gitignore', 0.25],
    ['dependency-health', 0.5],
  ],
  tests: [
    ['tests-presence', 0.6],
    ['ci-workflow', 0.4],
  ],
  docs: [
    ['readme-quality', 0.55],
    ['license', 0.45],
  ],
  architecture: [
    ['ci-workflow', 0.2],
    ['dependency-health', 0.25],
    ['todo-count', 0.15],
    ['largest-files', 0.15],
    ['commit-recency', 0.25],
  ],
};

/** docs/checks.md §11 — Security 30% · Tests 25% · Docs 20% · Architecture 25%. */
export const OVERALL_WEIGHTS: ReadonlyArray<readonly [SubGradeKey, number]> = [
  ['security', 0.3],
  ['tests', 0.25],
  ['docs', 0.2],
  ['architecture', 0.25],
];

function weightedMean(items: ReadonlyArray<readonly [number, number]>): number {
  const totalWeight = items.reduce((acc, [weight]) => acc + weight, 0);
  if (totalWeight <= 0) return 0;
  const sum = items.reduce((acc, [weight, score]) => acc + weight * score, 0);
  return sum / totalWeight;
}

export function computeReportCard(findings: readonly AnyCheckResult[]): ReportCardOutput {
  const byId = new Map<CheckId, AnyCheckResult>();
  for (const finding of findings) byId.set(finding.id, finding);

  // Sub-grades: weighted mean of contributing (non-N/A) checks, renormalized.
  const subScores = new Map<SubGradeKey, number>();
  for (const key of Object.keys(SUBGRADE_WEIGHTS) as SubGradeKey[]) {
    const contributing: Array<readonly [number, number]> = [];
    for (const [checkId, weight] of SUBGRADE_WEIGHTS[key]) {
      const finding = byId.get(checkId);
      if (!finding || isNa(finding)) continue; // N/A drops out; weights renormalize
      contributing.push([weight, Math.max(0, Math.min(100, finding.score))]);
    }
    if (contributing.length > 0) subScores.set(key, weightedMean(contributing));
  }

  // Overall: weighted mean of the four sub-grades (renormalized if some are N/A).
  const overallEntries: Array<readonly [number, number]> = [];
  for (const [key, weight] of OVERALL_WEIGHTS) {
    const score = subScores.get(key);
    if (score === undefined) continue;
    overallEntries.push([weight, score]);
  }

  const checkRows: CheckRow[] = findings.map((finding) => {
    if (isNa(finding)) {
      return { id: finding.id, score: null, letter: null, na: true, reason: finding.reason };
    }
    return { id: finding.id, score: finding.score, letter: scoreToLetter(finding.score), na: false };
  });

  if (overallEntries.length === 0) {
    return { grades: null, checkRows };
  }

  const overallScore = weightedMean(overallEntries);
  const grade = (score: number): GradedScore => ({ score: Math.round(score * 100) / 100, letter: scoreToLetter(score) });

  const grades: ReportCard = {
    overall: grade(overallScore),
    security: grade(subScores.get('security') ?? 0),
    tests: grade(subScores.get('tests') ?? 0),
    docs: grade(subScores.get('docs') ?? 0),
    architecture: grade(subScores.get('architecture') ?? 0),
  };
  return { grades, checkRows };
}
