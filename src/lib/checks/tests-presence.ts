import type { CheckResult, RepoTree, SubGradeKey } from './types';
import { clampScore, safeParseJson, segments, sortedPaths } from './util';

/**
 * C1 — tests-presence (docs/checks.md).
 * (a) test-ish directories containing ≥1 file (top level + one level deep)
 * (b) test files anywhere
 * (c) test runner detection in package.json (root + workspaces)
 */
const TEST_DIR_NAMES = new Set(['test', 'tests', '__tests__', 'spec', 'e2e', 'cypress']);

const TEST_FILE_PATTERNS: RegExp[] = [
  /\.(test|spec)\.[cm]?[jt]sx?$/,
  /(^|\/)test_[^/]*\.py$/,
  /(^|\/)[^/]+_test\.go$/,
  /(^|\/)[^/]*Test\.(java|kt)$/,
  /(^|\/)test_[^/]*\.rb$/,
];

const RUNNER_SCRIPT_RE = /(^|\s|")(jest|vitest|mocha|pytest|go test|cargo test|rake|playwright|cypress|tsc --)|(\bnode --test\b)/i;
const RUNNER_DEVDEP_RE = /^(jest|vitest|mocha|@playwright\/test|cypress|pytest|go|@vitest\/.*)$/i;

interface PackageJsonInfo {
  path: string;
  scripts: Record<string, unknown>;
  devDeps: Record<string, unknown>;
}

function collectPackageJsons(tree: RepoTree): PackageJsonInfo[] {
  const out: PackageJsonInfo[] = [];
  for (const path of sortedPaths(tree)) {
    if (!path.endsWith('package.json')) continue;
    // Root package.json or a workspace package.json (workspaces/* convention).
    if (path !== 'package.json' && !/^[^/]+\/package\.json$/.test(path)) continue;
    const parsed = safeParseJson(tree[path]?.text ?? null);
    if (!parsed) continue;
    out.push({
      path,
      scripts: (parsed['scripts'] as Record<string, unknown> | undefined) ?? {},
      devDeps: ((parsed['devDependencies'] as Record<string, unknown> | undefined) ?? {}),
    });
  }
  return out;
}

export function checkTestsPresence(tree: RepoTree): CheckResult {
  const paths = sortedPaths(tree);
  const pkgs = collectPackageJsons(tree);
  const isJsRepo = pkgs.length > 0;

  // (a) test directories at depth 1–2 containing ≥1 file
  const dirsWithFiles = new Set<string>();
  for (const path of paths) {
    const segs = segments(path);
    for (let depth = 1; depth <= 2 && depth < segs.length; depth++) {
      const dirPath = segs.slice(0, depth).join('/');
      if (TEST_DIR_NAMES.has(segs[depth - 1] ?? '')) dirsWithFiles.add(dirPath);
    }
  }
  const testDirs = [...dirsWithFiles].sort();

  // (b) test files anywhere
  const testFiles = paths.filter((p) => TEST_FILE_PATTERNS.some((re) => re.test(p)));

  // (c) runner detection
  let runner: string | null = null;
  let script: string | null = null;
  outer: for (const pkg of pkgs) {
    for (const [name, value] of Object.entries(pkg.scripts)) {
      const command = typeof value === 'string' ? value : '';
      if (/test/i.test(name) && command && RUNNER_SCRIPT_RE.test(command)) {
        const m = /jest|vitest|mocha|pytest|go test|cargo test|rake|playwright|cypress|node --test/i.exec(command);
        runner = m?.[0]?.toLowerCase() ?? 'test';
        script = `${name}: ${command}`;
        break outer;
      }
    }
    for (const dep of Object.keys(pkg.devDeps)) {
      const m = RUNNER_DEVDEP_RE.exec(dep);
      if (m) {
        runner = m[1]?.toLowerCase() ?? dep.toLowerCase();
        break outer;
      }
    }
  }

  const count = testFiles.length;
  let filePoints = 0;
  if (count >= 1 && count <= 3) filePoints = 10;
  else if (count >= 4 && count <= 10) filePoints = 15;
  else if (count > 10) filePoints = 25;

  let score: number;
  if (isJsRepo) {
    score = (runner ? 50 : 0) + (testDirs.length > 0 ? 25 : 0) + filePoints;
  } else {
    // Non-JS repo: skip (c); (a)+(b) scaled ×2 (docs/checks.md C1).
    score = ((testDirs.length > 0 ? 25 : 0) + filePoints) * 2;
  }
  score = clampScore(score);

  const hotspots =
    score < 50 && runner === null
      ? [
          {
            file: '.',
            message: 'no test runner detected',
            fix: 'add vitest/jest and a `test` script covering the core module',
          },
        ]
      : undefined;

  return {
    id: 'tests-presence',
    score,
    subGrades: ['tests'],
    weight: 0.6,
    detail: {
      runner,
      script,
      testDirs: testDirs.slice(0, 10),
      testFileCount: count,
      samples: testFiles.slice(0, 5),
    },
    hotspots,
  };
}

export const TESTS_PRESENCE_SUBGRADES: readonly SubGradeKey[] = ['tests'];
