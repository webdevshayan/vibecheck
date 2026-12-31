import type { CheckResult, RepoTree } from './types';
import { clampScore, round1, sortedPaths } from './util';

/**
 * C8 — largest-files (docs/checks.md). Repo hygiene: oversized files, committed
 * node_modules, binaries with source-looking names. Sub-grades: architecture
 * (0.15).
 */
const ASSET_RE = /\.(png|jpe?g|gif|webp|woff2?|zip|mp4|mp3|pdf|ico|svgz)$/i;
const LOCKFILE_RE = /(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb)$|-lock\.json$/;
const SOURCE_EXT_RE = /\.(js|mjs|cjs|ts|tsx|jsx|py|go|rs|java|rb|php|c|cpp|h|cs|swift|kt|sql|sh)$/i;
const MB = 1024 * 1024;

export function checkLargestFiles(tree: RepoTree): CheckResult {
  const paths = sortedPaths(tree);
  const entries = paths
    .map((file) => ({ file, bytes: tree[file]?.bytes ?? 0 }))
    .sort((a, b) => b.bytes - a.bytes || (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));

  const committedNodeModules = paths.some((p) => /(^|\/)node_modules\//.test(p));

  const flagged: Array<{ file: string; bytes: number; reason: string }> = [];
  let over1mbPenalty = 0;
  let over5mbPenalty = 0;

  for (const entry of entries) {
    const isAsset = ASSET_RE.test(entry.file) || LOCKFILE_RE.test(entry.file);
    if (entry.bytes > 5 * MB) {
      over5mbPenalty += 20;
      flagged.push({ file: entry.file, bytes: entry.bytes, reason: 'oversized file (>5MB)' });
      continue; // 5MB+ files also count as >1MB, but the −20 replaces the −10
    }
    if (entry.bytes > MB && !isAsset) {
      over1mbPenalty += 10;
      flagged.push({ file: entry.file, bytes: entry.bytes, reason: 'large non-asset file (>1MB)' });
    } else if (entry.bytes > 512 * 1024 && SOURCE_EXT_RE.test(entry.file)) {
      flagged.push({ file: entry.file, bytes: entry.bytes, reason: 'committed binary with source-looking name' });
    }
  }

  let score = 100 - Math.min(50, over1mbPenalty) - Math.min(60, over5mbPenalty);
  if (committedNodeModules) score -= 20;
  score = clampScore(score);

  const hotspots: CheckResult['hotspots'] = flagged
    .filter((f) => f.bytes > MB)
    .slice(0, 2)
    .map((f) => ({
      file: f.file,
      message: `${f.file} is ${round1(f.bytes / MB)}MB`,
      fix: 'remove from git and use releases/LFS',
    }));

  return {
    id: 'largest-files',
    score,
    subGrades: ['architecture'],
    weight: 0.15,
    detail: {
      largest: entries.slice(0, 10),
      flagged: flagged.slice(0, 10),
      committedNodeModules,
    },
    hotspots,
  };
}
