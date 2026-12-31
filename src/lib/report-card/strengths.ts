import { isNa, type AnyCheckResult, type CheckId, type CheckResult } from './types';

/**
 * lib/report-card/strengths.ts — top-3 strengths derived from check findings
 * (fallback when the LLM pass is unavailable). Best-scoring checks first,
 * deterministic tie-break on check id.
 */
export function deriveStrengths(
  findings: readonly AnyCheckResult[],
  labels: Partial<Record<CheckId, string>>,
  max = 3,
  minScore = 60,
): string[] {
  const scored = findings
    .filter((f): f is CheckResult => !isNa(f) && f.score >= minScore)
    .sort((a, b) => b.score - a.score || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const out: string[] = [];
  for (const finding of scored) {
    if (isNa(finding)) continue;
    const label = labels[finding.id] ?? finding.id;
    out.push(`${label} looks solid (${finding.score}/100)`);
    if (out.length >= max) break;
  }
  return out;
}
