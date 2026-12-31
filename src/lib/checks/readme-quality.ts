import type { CheckResult, RepoTree } from './types';
import { clampScore, findRootFile } from './util';

/**
 * C3 — readme-quality (docs/checks.md). Length buckets + section inventory +
 * badges in the first 30 lines. Sub-grades: docs (0.55).
 */
const README_CANDIDATES = ['README.md', 'readme.md', 'README.markdown', 'README', 'readme', 'readme.txt'];

const SECTION_RES: ReadonlyArray<readonly [string, RegExp]> = [
  ['install', /install|setup|getting started/i],
  ['usage', /usage|example|quickstart/i],
  ['contributing', /contribut/i],
  ['license', /licen[cs]e/i],
  ['docs', /\bapi\b|docs|documentation/i],
];

export function checkReadmeQuality(tree: RepoTree): CheckResult {
  const readmePath = findRootFile(tree, README_CANDIDATES);
  const text = readmePath ? (tree[readmePath]?.text ?? null) : null;

  if (readmePath === null || text === null) {
    return {
      id: 'readme-quality',
      score: 0,
      subGrades: ['docs'],
      weight: 0.55,
      detail: { exists: false, bytes: 0, h2Count: 0, sectionsFound: [], badgeCount: 0, hasCodeFence: false },
      hotspots: [
        {
          file: 'README.md',
          message: 'README.md missing',
          fix: 'add install, usage, and license sections',
        },
      ],
    };
  }

  const bytes = tree[readmePath]?.bytes ?? 0;
  const lines = text.split('\n');
  const h2Count = lines.filter((l) => /^##\s+\S/.test(l)).length;
  const badgeCount = lines
    .slice(0, 30)
    .join('\n')
    .match(/!\[[^\]]*\]\([^)]+\)/g)?.length ?? 0;
  const hasCodeFence = /^```/m.test(text);

  const sectionsFound: string[] = [];
  for (const [label, re] of SECTION_RES) {
    if (lines.some((l) => re.test(l))) sectionsFound.push(label);
  }

  let score: number;
  if (bytes < 500) score = 10;
  else if (bytes < 1500) score = 35;
  else if (bytes < 4000) score = 60;
  else if (bytes < 12000) score = 80;
  else score = 90;
  score += Math.min(30, sectionsFound.length * 8);
  if (badgeCount >= 3) score += 5;
  if (hasCodeFence) score += 2;
  score = clampScore(score);

  const hotspots: CheckResult['hotspots'] =
    bytes < 500
      ? [
          {
            file: readmePath,
            message: 'thin README (<500 bytes)',
            fix: 'add install, usage, and license sections',
          },
        ]
      : undefined;

  return {
    id: 'readme-quality',
    score,
    subGrades: ['docs'],
    weight: 0.55,
    detail: { exists: true, bytes, h2Count, sectionsFound, badgeCount, hasCodeFence },
    hotspots,
  };
}
