import type { CheckResult, RepoTree } from './types';
import { clampScore, sortedPaths } from './util';

/**
 * C2 — ci-workflow (docs/checks.md). Inventory of .github/workflows/*.yml plus
 * fallback platform detection. Sub-grades: tests (0.40) + architecture (0.20).
 */
const PLATFORM_FILES: ReadonlyArray<readonly [string, RegExp]> = [
  ['circleci', /(^|\/)\.circleci\/config\.yml$/],
  ['gitlab', /(^|\/)\.gitlab-ci\.yml$/],
  ['azure', /(^|\/)azure-pipelines\.ya?ml$/],
  ['jenkins', /(^|\/)Jenkinsfile$/],
  ['travis', /(^|\/)\.travis\.yml$/],
];

const TEST_JOB_RE = /npm test|npm run test|vitest|jest|pytest|go test|cargo test|make test|\bnode --test\b/i;
const JOB_KEY_RE = /\b(ci|test|build|lint|release|deploy|e2e)\b/i;

export function checkCiWorkflow(tree: RepoTree): CheckResult {
  const paths = sortedPaths(tree);
  const workflows = paths.filter((p) => /^\.github\/workflows\/[^/]+\.(yml|yaml)$/.test(p));

  let hasTestJob = false;
  let jobKeyHit = false;
  for (const wf of workflows) {
    const text = tree[wf]?.text ?? '';
    if (TEST_JOB_RE.test(text)) hasTestJob = true;
    if (JOB_KEY_RE.test(text)) jobKeyHit = true;
  }

  const platforms: string[] = [];
  for (const [label, re] of PLATFORM_FILES) {
    if (paths.some((p) => re.test(p))) platforms.push(label);
  }

  let score: number;
  if (workflows.length === 0) {
    score = 0;
  } else if (workflows.length === 1) {
    score = 60;
  } else if (workflows.length <= 3) {
    score = 80;
  } else {
    score = 90;
  }
  if (hasTestJob) score = Math.min(100, score + 10);
  // A workflow file that exists but matches no known job key is still CI; the
  // spec ties the +10 bonus to test jobs only, so jobKeyHit only feeds detail.
  void jobKeyHit;

  const hotspots =
    score === 0
      ? [
          {
            file: '.github/workflows',
            message: '.github/workflows missing',
            fix: 'add a CI workflow running lint+test on push/PR',
          },
        ]
      : undefined;

  return {
    id: 'ci-workflow',
    score: clampScore(score),
    subGrades: ['tests', 'architecture'],
    weight: 0.4,
    detail: {
      workflows: workflows.slice(0, 10),
      hasTestJob,
      platforms,
    },
    hotspots,
  };
}
