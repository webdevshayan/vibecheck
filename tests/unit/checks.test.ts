import { describe, expect, it } from 'vitest';
import { runAllChecks, CHECK_ORDER } from '../../src/lib/checks';
import { checkTestsPresence } from '../../src/lib/checks/tests-presence';
import { checkCiWorkflow } from '../../src/lib/checks/ci-workflow';
import { checkReadmeQuality } from '../../src/lib/checks/readme-quality';
import { checkLicense, classifyLicense } from '../../src/lib/checks/license';
import { checkGitignore } from '../../src/lib/checks/gitignore';
import { checkDependencyHealth } from '../../src/lib/checks/dependency-health';
import { checkTodoCount } from '../../src/lib/checks/todo-count';
import { checkLargestFiles } from '../../src/lib/checks/largest-files';
import { checkCommitRecency } from '../../src/lib/checks/commit-recency';
import { FIXED_NOW, makeMeta, makeTree, MIT_LICENSE_TEXT, SAMPLE_GOOD_FILES } from '../helpers/fixtures';

describe('C1 tests-presence', () => {
  it('scores a healthy JS repo: runner(50) + dir(25) + 2 test files(+10)', () => {
    const r = checkTestsPresence(makeTree(SAMPLE_GOOD_FILES));
    expect(r.score).toBe(85);
    const detail = r.detail as Record<string, unknown>;
    expect(detail.runner).toBe('vitest');
    expect(detail.testFileCount).toBe(2);
  });

  it('uses the documented file-count scale: 1–3 files → +10 (capped at 100)', () => {
    // runner 50 + dir 25 + 10 = 85
    const r = checkTestsPresence(makeTree(SAMPLE_GOOD_FILES));
    expect(r.score).toBe(Math.min(100, 85));
  });

  it('zero tests and no runner → 0 with a root hotspot', () => {
    const r = checkTestsPresence(makeTree({ 'package.json': '{"name":"x"}', 'src/index.ts': 'export = 1;' }));
    expect(r.score).toBe(0);
    expect(r.hotspots?.[0]?.message).toBe('no test runner detected');
    expect(r.hotspots?.[0]?.fix).toContain('vitest/jest');
  });

  it('non-JS repo: (a)+(b) scaled ×2, no runner requirement', () => {
    const r = checkTestsPresence(
      makeTree({
        'tests/test_app.py': 'def test_x(): pass\n',
        'app.py': 'print(1)\n',
        'requirements.txt': 'flask\n',
      }),
    );
    // dir 25 + files 10 → ×2 = 70
    expect(r.score).toBe(70);
  });

  it('counts test_*.py and *_test.go files', () => {
    const r = checkTestsPresence(makeTree({ 'pkg/a_test.go': 'package a', 'go.mod': 'module x' }));
    expect((r.detail as Record<string, unknown>).testFileCount).toBe(1);
  });
});

describe('C2 ci-workflow', () => {
  it('zero workflows → 0 + hotspot', () => {
    const r = checkCiWorkflow(makeTree({ 'src/index.ts': 'x' }));
    expect(r.score).toBe(0);
    expect(r.hotspots?.[0]?.message).toBe('.github/workflows missing');
  });

  it('one workflow → 60, +10 with a test job', () => {
    const withTest = checkCiWorkflow(
      makeTree({ '.github/workflows/ci.yml': 'jobs:\n  test:\n    steps:\n      - run: npm test\n' }),
    );
    expect(withTest.score).toBe(70);
    expect((withTest.detail as Record<string, unknown>).hasTestJob).toBe(true);

    const withoutTest = checkCiWorkflow(
      makeTree({ '.github/workflows/release.yml': 'jobs:\n  release:\n    steps:\n      - run: npm publish\n' }),
    );
    expect(withoutTest.score).toBe(60);
  });

  it('2–3 workflows → 80, ≥4 → 90', () => {
    const three = checkCiWorkflow(
      makeTree({
        '.github/workflows/a.yml': 'jobs:\n  build: {}\n',
        '.github/workflows/b.yml': 'jobs:\n  lint: {}\n',
        '.github/workflows/c.yml': 'jobs:\n  deploy: {}\n',
      }),
    );
    expect(three.score).toBe(80);
    const four = checkCiWorkflow(
      makeTree({
        '.github/workflows/a.yml': 'jobs: {}',
        '.github/workflows/b.yml': 'jobs: {}',
        '.github/workflows/c.yml': 'jobs: {}',
        '.github/workflows/d.yml': 'jobs: {}',
      }),
    );
    expect(four.score).toBe(90);
  });

  it('detects fallback CI platforms', () => {
    const r = checkCiWorkflow(makeTree({ '.gitlab-ci.yml': 'test:script: npm test\n' }));
    expect((r.detail as Record<string, unknown>).platforms).toEqual(['gitlab']);
    expect(r.score).toBe(0); // no .github/workflows file
  });
});

describe('C3 readme-quality', () => {
  it('missing README → 0 + hotspot', () => {
    const r = checkReadmeQuality(makeTree({ 'src/index.ts': 'x' }));
    expect(r.score).toBe(0);
    expect(r.hotspots?.[0]?.message).toBe('README.md missing');
  });

  it('thin README (<500 bytes) → low score + hotspot', () => {
    const r = checkReadmeQuality(makeTree({ 'README.md': '# tiny\n' }));
    expect(r.score).toBe(10);
    expect(r.hotspots?.[0]?.message).toContain('thin README');
  });

  it('good README: sections, badges, code fence boost the score', () => {
    const r = checkReadmeQuality(makeTree(SAMPLE_GOOD_FILES));
    expect(r.score).toBeGreaterThanOrEqual(80);
    const detail = r.detail as Record<string, unknown>;
    expect(detail.sectionsFound).toEqual(expect.arrayContaining(['install', 'usage', 'contributing', 'license', 'docs']));
    expect(detail.badgeCount).toBe(3);
    expect(detail.hasCodeFence).toBe(true);
  });
});

describe('C4 license', () => {
  it.each([
    ['MIT License\n\nPermission is hereby granted, free of charge...', 'MIT'],
    ['Apache License\nVersion 2.0, January 2004', 'Apache-2.0'],
    ['GNU General Public License\nVersion 3, 29 June 2007', 'GPL-3.0'],
    ['ISC License\n\nPermission to use, copy, modify, and/or distribute this software for any purpose', 'ISC'],
    ['Mozilla Public License Version 2.0', 'MPL-2.0'],
    ['This is free and unencumbered software released into the public domain.', 'Unlicense'],
    ['CC0 1.0 Universal', 'CC0-1.0'],
  ])('classifies %j → %s', (text, spdx) => {
    expect(classifyLicense(text)).toBe(spdx);
  });

  it('missing file → 0 with hotspot; GPL → 70; custom → 50', () => {
    expect(checkLicense(makeTree({ 'src/x.ts': '' }), null).score).toBe(0);
    const gpl = checkLicense(makeTree({ LICENSE: 'GNU General Public License\nVersion 2' }), 'GPL-2.0');
    expect(gpl.score).toBe(70);
    const custom = checkLicense(makeTree({ LICENSE: 'Do whatever you want but not really.' }), null);
    expect(custom.score).toBe(50);
    expect((custom.detail as Record<string, unknown>).spdx).toBe('custom');
  });

  it('records API spdx mismatch without a hotspot', () => {
    const r = checkLicense(makeTree({ LICENSE: MIT_LICENSE_TEXT }), 'Apache-2.0');
    const detail = r.detail as Record<string, unknown>;
    expect(detail.mismatch).toBe(true);
    expect(r.score).toBe(100);
    expect(r.hotspots).toBeUndefined();
  });
});

describe('C5 gitignore', () => {
  it('missing → 0 + hotspot', () => {
    const r = checkGitignore(makeTree({ 'src/index.ts': '' }), 'TypeScript');
    expect(r.score).toBe(0);
    expect(r.hotspots?.[0]?.message).toBe('.gitignore missing');
  });

  it('full Node coverage incl. .env* → 100', () => {
    const r = checkGitignore(makeTree({ '.gitignore': 'node_modules/\n.env\n.env.*\ndist/\n.DS_Store\n' }), 'TypeScript');
    expect(r.score).toBe(100);
    expect((r.detail as Record<string, unknown>).ignoresEnvFiles).toBe(true);
  });

  it('present but no .env coverage → hotspot about .env files', () => {
    const r = checkGitignore(makeTree({ '.gitignore': 'node_modules/\ndist/\n' }), 'TypeScript');
    expect(r.hotspots?.[0]?.message).toBe('.env files not ignored');
    expect(r.score).toBe(80); // 40 base + node_modules + build output
  });

  it('.DS_Store-only stub is capped at 30', () => {
    const r = checkGitignore(makeTree({ '.gitignore': '.DS_Store\n' }), 'TypeScript');
    expect(r.score).toBe(30);
  });

  it('python categories apply for Python repos', () => {
    const r = checkGitignore(makeTree({ '.gitignore': '__pycache__/\n.venv/\n*.pyc\n' }), 'Python');
    expect((r.detail as Record<string, unknown>).covers).toEqual(expect.arrayContaining(['pycache', 'virtualenv', 'pyc']));
  });
});

describe('C6 dependency-health', () => {
  it('no manifest at all → 40, manifest:false', () => {
    const r = checkDependencyHealth(makeTree({ 'src/x.ts': '' }));
    expect(r.score).toBe(40);
    expect((r.detail as Record<string, unknown>).manifest).toBe(false);
  });

  it('lockfile + pinned deps + no advisories → high score', () => {
    const r = checkDependencyHealth(
      makeTree({
        'package.json': JSON.stringify({
          dependencies: { express: '4.19.2', zod: '3.23.8' },
          devDependencies: { vitest: '1.6.0' },
        }),
        'package-lock.json': '{}',
      }),
    );
    expect(r.score).toBe(100);
    expect((r.detail as Record<string, unknown>).lockfile).toBe('package-lock.json');
  });

  it('deprecated package (request) → −15 + hotspot with fix', () => {
    const r = checkDependencyHealth(
      makeTree({
        'package.json': JSON.stringify({ dependencies: { request: '2.88.2' } }),
        'package-lock.json': '{}',
      }),
    );
    expect(r.score).toBe(40 + 40 + 20 - 15); // manifest + lockfile + pinned-share bonus − advisory
    const hotspots = r.hotspots ?? [];
    expect(hotspots.some((h) => h.message.includes('"request"'))).toBe(true);
    expect(hotspots.find((h) => h.message.includes('request'))?.fix).toBe('migrate to native fetch');
  });

  it('version-gated advisories: crypto-js <4.2.0 flagged, ≥4.2.0 clean, unparseable skipped', () => {
    const below = checkDependencyHealth(makeTree({ 'package.json': '{"dependencies":{"crypto-js":"4.1.1"}}', 'package-lock.json': '{}' }));
    expect(((below.detail as Record<string, unknown>).advisories as unknown[]).length).toBe(1);
    const at = checkDependencyHealth(makeTree({ 'package.json': '{"dependencies":{"crypto-js":"4.2.0"}}', 'package-lock.json': '{}' }));
    expect(((at.detail as Record<string, unknown>).advisories as unknown[]).length).toBe(0);
    const unparsed = checkDependencyHealth(makeTree({ 'package.json': '{"dependencies":{"crypto-js":"github:foo/bar"}}', 'package-lock.json': '{}' }));
    expect(((unparsed.detail as Record<string, unknown>).advisories as unknown[]).length).toBe(0);
  });

  it('wildcard-heavy deps → −15 and an unpinned hotspot', () => {
    const r = checkDependencyHealth(
      makeTree({
        'package.json': JSON.stringify({ dependencies: { a: '*', b: 'latest', c: 'next' } }),
        'package-lock.json': '{}',
      }),
    );
    expect(r.score).toBe(40 + 40 - 15);
    expect((r.hotspots ?? []).some((h) => h.message.includes('unpinned'))).toBe(true);
  });
});

describe('C7 todo-count', () => {
  it('no TODOs → 100', () => {
    expect(checkTodoCount(makeTree({ 'src/index.ts': 'const a = 1;\n'.repeat(100) })).score).toBe(100);
  });

  it('word-bounded: prose "todo" does not match, "TODO:" does', () => {
    const r = checkTodoCount(makeTree({ 'src/index.ts': 'autodoc method\n// TODO: fix\n'.repeat(10) }));
    expect((r.detail as Record<string, unknown>).total).toBe(10);
  });

  it('density > 1.5 → hotspot naming the top file (file:line)', () => {
    const lines = Array.from({ length: 100 }, (_, i) => (i === 4 ? '// FIXME: x' : 'code'));
    const r = checkTodoCount(makeTree({ 'src/big.ts': lines.join('\n'), 'src/other.ts': 'x' }));
    expect(r.hotspots?.[0]?.file).toBe('src/big.ts');
    expect(r.hotspots?.[0]?.line).toBe(5);
    expect(r.score).toBeLessThan(85);
  });

  it('skips node_modules, dist and minified files', () => {
    const r = checkTodoCount(
      makeTree({
        'node_modules/pkg/index.js': '// TODO: a\n'.repeat(50),
        'dist/bundle.min.js': '// FIXME: b\n'.repeat(50),
        'src/index.ts': '// TODO: real\n',
      }),
    );
    expect((r.detail as Record<string, unknown>).total).toBe(1);
  });
});

describe('C8 largest-files', () => {
  const MB = 1024 * 1024;

  it('no large files → 100', () => {
    const r = checkLargestFiles(makeTree({ 'src/index.ts': 1000, 'README.md': 2000 }));
    expect(r.score).toBe(100);
    expect((r.detail as Record<string, unknown>).committedNodeModules).toBe(false);
  });

  it('non-asset >1MB files are flagged and penalized (max −50)', () => {
    const r = checkLargestFiles(
      makeTree({ 'data/dump.sql': 2 * MB, 'data/other.sql': 2 * MB, 'src/index.ts': 100 }),
    );
    expect(r.score).toBe(80);
    expect((r.detail as Record<string, unknown>).flagged).toEqual(
      expect.arrayContaining([expect.objectContaining({ file: 'data/dump.sql' })]),
    );
  });

  it('>5MB files cost −20 each (stacking, floor 0); assets are exempt from the 1MB rule', () => {
    const asset = checkLargestFiles(makeTree({ 'assets/big.png': 6 * MB }));
    expect(asset.score).toBe(80);
    const five = checkLargestFiles(
      makeTree({ 'a/dump1.bin': 6 * MB, 'b/dump2.bin': 6 * MB, 'c/dump3.bin': 6 * MB, 'd/dump4.bin': 6 * MB }),
    );
    expect(five.score).toBe(40); // −20×4 capped at −60
  });

  it('committed node_modules → −20 and detail flag', () => {
    const r = checkLargestFiles(makeTree({ 'node_modules/pkg/index.js': 100, 'src/index.ts': 100 }));
    expect(r.score).toBe(80);
    expect((r.detail as Record<string, unknown>).committedNodeModules).toBe(true);
  });

  it('lockfiles are exempt from the >1MB penalty', () => {
    const r = checkLargestFiles(makeTree({ 'package-lock.json': 2 * MB }));
    expect(r.score).toBe(100);
  });
});

describe('C9 commit-recency', () => {
  it('buckets: ≤7d → 100, ≤30 → 90, ≤90 → 75, ≤180 → 55, ≤365 → 35, ≤2y → 15, >2y → 5', () => {
    const days = (n: number) => new Date(FIXED_NOW.getTime() - n * 86_400_000).toISOString();
    expect(checkCommitRecency(makeMeta({ pushedAt: days(3) }), FIXED_NOW).score).toBe(100);
    expect(checkCommitRecency(makeMeta({ pushedAt: days(20) }), FIXED_NOW).score).toBe(90);
    expect(checkCommitRecency(makeMeta({ pushedAt: days(80) }), FIXED_NOW).score).toBe(75);
    expect(checkCommitRecency(makeMeta({ pushedAt: days(150) }), FIXED_NOW).score).toBe(55);
    expect(checkCommitRecency(makeMeta({ pushedAt: days(300) }), FIXED_NOW).score).toBe(35);
    expect(checkCommitRecency(makeMeta({ pushedAt: days(700) }), FIXED_NOW).score).toBe(15);
    expect(checkCommitRecency(makeMeta({ pushedAt: days(800) }), FIXED_NOW).score).toBe(5);
  });

  it('archived repos cap at 30 with note in detail', () => {
    const r = checkCommitRecency(makeMeta({ pushedAt: FIXED_NOW.toISOString(), archived: true }), FIXED_NOW);
    expect(r.score).toBe(30);
    expect((r.detail as Record<string, unknown>).archived).toBe(true);
  });

  it('>365d → hotspot about staleness', () => {
    const days = (n: number) => new Date(FIXED_NOW.getTime() - n * 86_400_000).toISOString();
    const r = checkCommitRecency(makeMeta({ pushedAt: days(500) }), FIXED_NOW);
    expect(r.hotspots?.[0]?.message).toContain('last push 500 days ago');
  });
});

describe('runAllChecks — registry order and determinism', () => {
  const tree = makeTree(SAMPLE_GOOD_FILES);
  const meta = makeMeta();

  it('returns findings in C1..C9 order', () => {
    const findings = runAllChecks(tree, meta, FIXED_NOW);
    expect(findings.map((f) => f.id)).toEqual([...CHECK_ORDER]);
  });

  it('is byte-for-byte deterministic across runs (checks.md §12)', () => {
    const a = JSON.stringify(runAllChecks(tree, meta, FIXED_NOW));
    const b = JSON.stringify(runAllChecks(tree, meta, FIXED_NOW));
    expect(a).toBe(b);
  });

  it('never includes file contents in detail objects (only paths/counts)', () => {
    const findings = runAllChecks(tree, meta, FIXED_NOW);
    const serialized = JSON.stringify(findings);
    // A distinctive string from README body must never leak into findings.
    expect(serialized).not.toContain('deterministic grading fixture');
  });

  it('completes the full 9-check suite well under the 5s budget on a big tree', () => {
    const bigTree: Record<string, string | number> = { ...SAMPLE_GOOD_FILES };
    for (let i = 0; i < 800; i++) {
      bigTree[`src/mod${i}.ts`] = `export const v${i} = ${i};\n// TODO: item ${i}\n`;
    }
    const start = Date.now();
    runAllChecks(makeTree(bigTree), meta, FIXED_NOW);
    expect(Date.now() - start).toBeLessThan(5000);
  });
});
