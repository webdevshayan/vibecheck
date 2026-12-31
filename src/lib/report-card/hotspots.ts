import { isNa, type AnyCheckResult, type CheckResult, type Hotspot } from './types';

/**
 * lib/report-card/hotspots.ts — top-3 hot spots derived from check findings
 * (fallback when the LLM pass is unavailable). Worst-scoring checks first;
 * deterministic tie-break on check id.
 */
export function deriveHotspots(findings: readonly AnyCheckResult[], max = 3): Hotspot[] {
  const scored = findings
    .filter((f): f is CheckResult => !isNa(f) && Array.isArray(f.hotspots) && f.hotspots.length > 0)
    .sort((a, b) => a.score - b.score || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const out: Hotspot[] = [];
  for (const finding of scored) {
    if (!isNa(finding)) {
      for (const hotspot of finding.hotspots ?? []) {
        out.push(hotspot);
        if (out.length >= max) return out;
      }
    }
  }
  return out;
}
