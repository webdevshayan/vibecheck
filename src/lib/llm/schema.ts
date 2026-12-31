import { z } from 'zod';
import type { CheckResult, CheckId, Hotspot } from '../report-card/types';

/**
 * lib/llm/schema.ts — the LLM's output is UNTRUSTED DATA (security.md §5).
 * Zod-validated, then length-capped post-validation; anything that does not
 * conform is dropped and the review proceeds engine-only.
 */

const HotspotSchema = z.object({
  file: z.string(),
  line: z.number().int().positive().optional(),
  message: z.string(),
  fix: z.string(),
});

const RawSummarySchema = z.object({
  blurb: z.string(),
  // Array caps are enforced post-validation (slice to ≤3), not by schema
  // rejection — over-length arrays get truncated like over-length strings.
  hotspots: z.array(HotspotSchema),
  strengths: z.array(z.string()),
});

export interface ValidatedSummary {
  blurb: string;
  hotspots: Hotspot[];
  strengths: string[];
}

const BLURB_MAX = 280;
const MESSAGE_MAX = 120;
const FIX_MAX = 120;
const STRENGTH_MAX = 120;

/**
 * Shape-validate (strict), then enforce the length caps in code — not by
 * prompt instruction alone (security.md §5.1/5.2).
 */
export function validateSummary(raw: unknown, allowedPaths: ReadonlySet<string>): ValidatedSummary | null {
  const parsed = RawSummarySchema.safeParse(raw);
  if (!parsed.success) return null;
  const { blurb, hotspots, strengths } = parsed.data;

  // Hotspot `file` values must be paths the engine actually produced — an
  // LLM-invented path (or injection payload) cannot survive this allowlist.
  const keptHotspots = hotspots
    .filter((h) => allowedPaths.has(h.file))
    .slice(0, 3)
    .map((h) => ({
      file: h.file,
      line: h.line,
      message: h.message.slice(0, MESSAGE_MAX),
      fix: h.fix.slice(0, FIX_MAX),
    }));

  return {
    blurb: blurb.slice(0, BLURB_MAX),
    hotspots: keptHotspots,
    strengths: strengths.slice(0, 3).map((s) => s.slice(0, STRENGTH_MAX)),
  };
}

export interface SummarizeInput {
  repoName: string;
  grades: { overall: number; security: number; tests: number; docs: number; architecture: number };
  findings: ReadonlyArray<CheckResult | { id: CheckId; na: true; reason: string; subGrades: unknown[] }>;
}

/** The exact payload handed to the model — structured findings ONLY (§5.1). */
export function buildFindingsPayload(input: SummarizeInput): string {
  return JSON.stringify({
    repo: input.repoName,
    grades: input.grades,
    checks: input.findings.map((f) => ({
      id: f.id,
      score: 'score' in f ? f.score : null,
      na: 'na' in f ? f.na : undefined,
      detail: 'detail' in f ? f.detail : undefined,
    })),
  });
}
