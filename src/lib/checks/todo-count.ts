import type { CheckResult, RepoTree } from './types';
import { clampScore, round1, sortedPaths } from './util';

/**
 * C7 — todo-count (docs/checks.md). TODO/FIXME/HACK/XXX density per 1000 lines
 * of scanned code. Sub-grades: architecture (0.15).
 */
const TODO_RE = /\b(TODO|FIXME|HACK|XXX)\b[:( ]/g;

const SKIP_SEGMENT_RE = /(^|\/)(node_modules|dist|build|vendor|third_party|coverage)(\/|$)/;
const MINIFIED_RE = /\.min\.(js|mjs|cjs|css)$/;

function firstMatchLine(text: string): number | null {
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    TODO_RE.lastIndex = 0;
    if (TODO_RE.test(lines[i] ?? '')) return i + 1;
  }
  return null;
}

export function checkTodoCount(tree: RepoTree): CheckResult {
  const counts: Array<{ file: string; count: number; line: number | null }> = [];
  let total = 0;
  let scannedLines = 0;

  for (const path of sortedPaths(tree)) {
    const entry = tree[path];
    if (!entry || entry.text === undefined) continue; // binary or oversized
    if (SKIP_SEGMENT_RE.test(path) || MINIFIED_RE.test(path)) continue;
    const matches = entry.text.match(TODO_RE)?.length ?? 0;
    scannedLines += entry.lines ?? 0;
    if (matches > 0) {
      counts.push({ file: path, count: matches, line: firstMatchLine(entry.text) });
      total += matches;
    }
  }

  counts.sort((a, b) => b.count - a.count || (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));
  const density = scannedLines > 0 ? total / (scannedLines / 1000) : total > 0 ? Infinity : 0;

  let score: number;
  if (total === 0) score = 100;
  else if (density <= 0.5) score = 85;
  else if (density <= 1.5) score = 70;
  else if (density <= 4) score = 50;
  else if (density <= 10) score = 30;
  else score = 10;

  const top = counts[0];
  const hotspots: CheckResult['hotspots'] =
    density > 1.5 && top
      ? [
          {
            file: top.file,
            line: top.line ?? undefined,
            message: `${total} TODO/FIXME in ${top.file}`,
            fix: 'triage or ticket the outstanding work',
          },
        ]
      : undefined;

  return {
    id: 'todo-count',
    score: clampScore(score),
    subGrades: ['architecture'],
    weight: 0.15,
    detail: {
      total,
      density: Number.isFinite(density) ? round1(density) : null,
      topFiles: counts.slice(0, 5).map((c) => ({ file: c.file, count: c.count })),
    },
    hotspots,
  };
}
