import type { AnyCheckResult, CheckId, RepoMeta, RepoTree } from './types';
import { checkCiWorkflow } from './ci-workflow';
import { checkCommitRecency } from './commit-recency';
import { checkDependencyHealth } from './dependency-health';
import { checkGitignore } from './gitignore';
import { checkLargestFiles } from './largest-files';
import { checkLicense } from './license';
import { checkReadmeQuality } from './readme-quality';
import { checkTestsPresence } from './tests-presence';
import { checkTodoCount } from './todo-count';

/** UI labels for the findings table (order = registry order = C1..C9). */
export const CHECK_LABELS: Record<CheckId, string> = {
  'tests-presence': 'Tests presence',
  'ci-workflow': 'CI workflow',
  'readme-quality': 'README quality',
  license: 'License',
  gitignore: '.gitignore',
  'dependency-health': 'Dependency health',
  'todo-count': 'TODO density',
  'largest-files': 'Repo hygiene',
  'commit-recency': 'Commit recency',
};

export const CHECK_ORDER: readonly CheckId[] = [
  'tests-presence',
  'ci-workflow',
  'readme-quality',
  'license',
  'gitignore',
  'dependency-health',
  'todo-count',
  'largest-files',
  'commit-recency',
];

type CheckFn = (tree: RepoTree, meta: RepoMeta, now: Date) => AnyCheckResult;

const REGISTRY: ReadonlyArray<readonly [CheckId, CheckFn]> = [
  ['tests-presence', (tree) => checkTestsPresence(tree)],
  ['ci-workflow', (tree) => checkCiWorkflow(tree)],
  ['readme-quality', (tree) => checkReadmeQuality(tree)],
  ['license', (tree, meta) => checkLicense(tree, meta.licenseSpdx)],
  ['gitignore', (tree, meta) => checkGitignore(tree, meta.language)],
  ['dependency-health', (tree) => checkDependencyHealth(tree)],
  ['todo-count', (tree) => checkTodoCount(tree)],
  ['largest-files', (tree) => checkLargestFiles(tree)],
  ['commit-recency', (_tree, meta, now) => checkCommitRecency(meta, now)],
];

/**
 * Run all 9 checks synchronously (<5s budget, no awaits inside checks —
 * docs/architecture.md §5/§6). Deterministic: same tree+meta+now → identical
 * results byte-for-byte.
 */
export function runAllChecks(tree: RepoTree, meta: RepoMeta, now: Date = new Date()): AnyCheckResult[] {
  return REGISTRY.map(([, run]) => run(tree, meta, now));
}
