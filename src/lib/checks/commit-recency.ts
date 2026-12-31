import type { CheckResult, RepoMeta } from './types';
import { clampScore } from './util';

/**
 * C9 — commit-recency (docs/checks.md). The one check allowed to see the clock
 * (via the review invocation time) plus meta.pushed_at / meta.archived.
 * Sub-grades: architecture (0.25).
 */
const DAY = 86_400_000;

export function checkCommitRecency(meta: RepoMeta, now: Date): CheckResult {
  const pushedMs = Date.parse(meta.pushedAt);
  const days = Number.isNaN(pushedMs) ? Number.POSITIVE_INFINITY : Math.max(0, (now.getTime() - pushedMs) / DAY);

  let score: number;
  if (days <= 7) score = 100;
  else if (days <= 30) score = 90;
  else if (days <= 90) score = 75;
  else if (days <= 180) score = 55;
  else if (days <= 365) score = 35;
  else if (days <= 730) score = 15;
  else score = 5;

  const archived = meta.archived;
  if (archived) score = Math.min(score, 30);

  const hotspots: CheckResult['hotspots'] =
    days > 365
      ? [
          {
            file: '.',
            message: `last push ${Math.floor(days)} days ago`,
            fix: 'confirm the project is still maintained before depending on it',
          },
        ]
      : undefined;

  return {
    id: 'commit-recency',
    score: clampScore(score),
    subGrades: ['architecture'],
    weight: 0.25,
    detail: {
      pushedAt: meta.pushedAt,
      daysSincePush: Number.isFinite(days) ? Math.floor(days) : null,
      archived,
    },
    hotspots,
  };
}
