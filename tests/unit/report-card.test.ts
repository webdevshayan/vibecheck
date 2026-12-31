import { describe, expect, it } from 'vitest';
import { scoreToLetter } from '../../src/lib/report-card/letters';
import { computeReportCard, SUBGRADE_WEIGHTS, OVERALL_WEIGHTS } from '../../src/lib/report-card/engine';
import { deriveHotspots } from '../../src/lib/report-card/hotspots';
import { deriveStrengths } from '../../src/lib/report-card/strengths';
import type { AnyCheckResult, CheckResult, CheckId } from '../../src/lib/report-card/types';
import { CHECK_LABELS } from '../../src/lib/checks';

function result(id: CheckId, score: number, subGrades: CheckResult['subGrades'], hotspots?: CheckResult['hotspots']): CheckResult {
  return { id, score, subGrades, weight: 0.5, detail: {}, hotspots };
}

function allPerfect(): AnyCheckResult[] {
  return [
    result('tests-presence', 100, ['tests']),
    result('ci-workflow', 100, ['tests', 'architecture']),
    result('readme-quality', 100, ['docs']),
    result('license', 100, ['security', 'docs']),
    result('gitignore', 100, ['security', 'architecture']),
    result('dependency-health', 100, ['security', 'architecture']),
    result('todo-count', 100, ['architecture']),
    result('largest-files', 100, ['architecture']),
    result('commit-recency', 100, ['architecture']),
  ];
}

describe('scoreToLetter — checks.md grade mapping incl. boundary values', () => {
  it.each([
    [100, 'A'],
    [90, 'A'],
    [89, 'B'],
    [80, 'B'],
    [79, 'C'],
    [70, 'C'],
    [69, 'D'],
    [60, 'D'],
    [59, 'E'],
    [50, 'E'],
    [49, 'F'],
    [0, 'F'],
  ])('%i → %s', (score, letter) => {
    expect(scoreToLetter(score)).toBe(letter);
  });

  it('clamps out-of-range and non-finite inputs', () => {
    expect(scoreToLetter(120)).toBe('A');
    expect(scoreToLetter(-5)).toBe('F');
    expect(scoreToLetter(NaN)).toBe('F');
  });
});

describe('computeReportCard — docs/checks.md §11 weights', () => {
  it('perfect findings → overall A with all sub-grades A', () => {
    const { grades } = computeReportCard(allPerfect());
    expect(grades?.overall).toEqual({ score: 100, letter: 'A' });
    for (const key of ['security', 'tests', 'docs', 'architecture'] as const) {
      expect(grades?.[key]).toEqual({ score: 100, letter: 'A' });
    }
  });

  it('sub-grade scores follow the documented weights (Security 30% overall)', () => {
    // C6 (deps) = 0, C4 (license) = 100, C5 (gitignore) = 100
    // security = 0.25*100 + 0.25*100 + 0.5*0 = 50
    const findings = allPerfect().map((f) => {
      if (f.id === 'dependency-health') return { ...f, score: 0 };
      return f;
    });
    const { grades } = computeReportCard(findings);
    expect(grades?.security.score).toBeCloseTo(50, 5);
    expect(grades?.security.letter).toBe('E');
  });

  it('overall = 0.30*security + 0.25*tests + 0.20*docs + 0.25*architecture', () => {
    const findings = allPerfect().map((f) => {
      if (f.id === 'dependency-health') return { ...f, score: 0 };
      if (f.id === 'commit-recency') return { ...f, score: 0 };
      return f;
    });
    // security=50, tests=100, docs=100, architecture: ci=100*0.2, deps=0*0.25, todo=100*0.15, files=100*0.15, recency=0*0.25
    // = (20 + 0 + 15 + 15 + 0) / (0.2+0.25+0.15+0.15+0.25) = 50/1 = 50
    // overall = 0.3*50 + 0.25*100 + 0.2*100 + 0.25*50 = 15+25+20+12.5 = 72.5 → C
    const { grades } = computeReportCard(findings);
    expect(grades?.architecture.score).toBeCloseTo(50, 5);
    expect(grades?.overall.score).toBeCloseTo(72.5, 5);
    expect(grades?.overall.letter).toBe('C');
  });

  it('weight tables match docs/checks.md §11 exactly', () => {
    expect(SUBGRADE_WEIGHTS.security).toEqual([
      ['license', 0.25],
      ['gitignore', 0.25],
      ['dependency-health', 0.5],
    ]);
    expect(SUBGRADE_WEIGHTS.tests).toEqual([
      ['tests-presence', 0.6],
      ['ci-workflow', 0.4],
    ]);
    expect(SUBGRADE_WEIGHTS.docs).toEqual([
      ['readme-quality', 0.55],
      ['license', 0.45],
    ]);
    expect(SUBGRADE_WEIGHTS.architecture).toEqual([
      ['ci-workflow', 0.2],
      ['dependency-health', 0.25],
      ['todo-count', 0.15],
      ['largest-files', 0.15],
      ['commit-recency', 0.25],
    ]);
    expect(OVERALL_WEIGHTS).toEqual([
      ['security', 0.3],
      ['tests', 0.25],
      ['docs', 0.2],
      ['architecture', 0.25],
    ]);
  });

  it('N/A checks drop out and remaining weights renormalize (checks.md §12)', () => {
    // security with dependency-health N/A: license(0.25)+gitignore(0.25) renormalize to 0.5/0.5.
    const findings = allPerfect().map((f) =>
      f.id === 'dependency-health' ? { id: f.id, na: true as const, reason: 'no manifest', subGrades: f.subGrades } : f,
    );
    const { grades, checkRows } = computeReportCard(findings);
    expect(grades?.security).toEqual({ score: 100, letter: 'A' });
    const depsRow = checkRows.find((r) => r.id === 'dependency-health');
    expect(depsRow?.na).toBe(true);
    expect(depsRow?.letter).toBeNull();
    expect(depsRow?.reason).toBe('no manifest');
  });

  it('all-N/A findings produce no grades', () => {
    const findings: AnyCheckResult[] = [
      { id: 'license', na: true, reason: 'nothing to check', subGrades: ['security', 'docs'] },
    ];
    const { grades } = computeReportCard(findings);
    expect(grades).toBeNull();
  });

  it('check rows expose letters for the findings table', () => {
    const findings = allPerfect().map((f) => (f.id === 'todo-count' ? { ...f, score: 73 } : f));
    const { checkRows } = computeReportCard(findings);
    expect(checkRows.find((r) => r.id === 'todo-count')).toEqual({ id: 'todo-count', score: 73, letter: 'C', na: false });
    expect(checkRows).toHaveLength(9);
  });

  it('is deterministic across two runs', () => {
    const findings = allPerfect().map((f) => ({ ...f, score: (f.id.length * 7) % 101 }));
    const a = JSON.stringify(computeReportCard(findings));
    const b = JSON.stringify(computeReportCard(findings));
    expect(a).toBe(b);
  });
});

describe('deriveHotspots / deriveStrengths', () => {
  it('orders hotspots worst-check-first and caps at 3', () => {
    const findings = [
      result('tests-presence', 60, ['tests'], [{ file: 'a.ts', message: 'm1', fix: 'f1' }]),
      result('ci-workflow', 20, ['tests'], [{ file: 'b.ts', message: 'm2', fix: 'f2' }]),
      result('license', 30, ['security'], [{ file: 'c.ts', message: 'm3', fix: 'f3' }]),
      result('gitignore', 10, ['security'], [{ file: 'd.ts', message: 'm4', fix: 'f4' }]),
    ];
    const hotspots = deriveHotspots(findings);
    expect(hotspots.map((h) => h.message)).toEqual(['m4', 'm2', 'm3']);
  });

  it('deriveStrengths labels top checks and caps at 3', () => {
    const findings = [
      result('tests-presence', 95, ['tests']),
      result('license', 100, ['security']),
      result('todo-count', 40, ['architecture']),
      result('ci-workflow', 80, ['tests']),
    ];
    const strengths = deriveStrengths(findings, CHECK_LABELS);
    expect(strengths).toHaveLength(3);
    expect(strengths[0]).toContain('License');
    expect(strengths.join(' ')).not.toContain('TODO');
  });

  it('ignores N/A findings in both derivations', () => {
    const findings: AnyCheckResult[] = [
      { id: 'license', na: true, reason: 'x', subGrades: ['security'] },
      result('tests-presence', 70, ['tests'], [{ file: 'a.ts', message: 'm', fix: 'f' }]),
    ];
    expect(deriveHotspots(findings)).toHaveLength(1);
    expect(deriveStrengths(findings, CHECK_LABELS)).toHaveLength(1);
  });
});
