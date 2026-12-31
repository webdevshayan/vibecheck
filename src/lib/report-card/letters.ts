import type { GradeLetter } from './types';

/**
 * docs/checks.md — single source of grade mapping, shared with the Beacon
 * engine: A ≥ 90, B ≥ 80, C ≥ 70, D ≥ 60, E ≥ 50, F < 50.
 * Applied to check scores, sub-grade averages and the overall score.
 */
export function scoreToLetter(rawScore: number): GradeLetter {
  const score = Number.isFinite(rawScore) ? Math.max(0, Math.min(100, Math.round(rawScore))) : 0;
  if (score >= 90) return 'A';
  if (score >= 80) return 'B';
  if (score >= 70) return 'C';
  if (score >= 60) return 'D';
  if (score >= 50) return 'E';
  return 'F';
}

export const LETTER_COLORS: Record<GradeLetter, string> = {
  A: '#22c55e',
  B: '#84cc16',
  C: '#eab308',
  D: '#f97316',
  E: '#ef4444',
  F: '#dc2626',
};
