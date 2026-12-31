import type { CheckResult, RepoTree } from './types';
import { clampScore } from './util';

/**
 * C5 — gitignore (docs/checks.md). Artifact coverage per primary language,
 * with the security-relevant `.env*` check. Sub-grades: security (0.25) +
 * architecture (0.25).
 */

interface Category {
  name: string;
  re: RegExp;
}

const NODE_CATEGORIES: Category[] = [
  { name: 'node_modules', re: /(^|\s|\.)node_modules\// },
  { name: 'env files', re: /(^|\s)\.env(\.\*|\*|(\.\w+)?)?$/m },
  { name: 'build output', re: /(^|\s)(dist|build|out)(\/|\*)?$/m },
];

const PYTHON_CATEGORIES: Category[] = [
  { name: 'pycache', re: /__pycache__/ },
  { name: 'virtualenv', re: /(^|\s)\.?venv\// },
  { name: 'pyc', re: /\*\.pyc/ },
];

const GO_CATEGORIES: Category[] = [
  { name: 'bin', re: /(^|\s)bin\/?(\*|$)/m },
  { name: 'binary artifacts', re: /\*\.exe|\*\.test|\*\.out/ },
  { name: 'vendor', re: /vendor\// },
];

const RUST_CATEGORIES: Category[] = [
  { name: 'target', re: /(^|\s)\/?target\/?(\*|$)/m },
];

const GENERAL_CATEGORIES: Category[] = [
  { name: 'os artifacts', re: /\.DS_Store/ },
  { name: 'ide dirs', re: /\.idea\/|\.vscode\// },
];

function categoriesFor(language: string | null, hasPackageJson: boolean): Category[] {
  const out: Category[] = [];
  switch (language) {
    case 'Python':
      out.push(...PYTHON_CATEGORIES);
      break;
    case 'Go':
      out.push(...GO_CATEGORIES);
      break;
    case 'Rust':
      out.push(...RUST_CATEGORIES);
      break;
    case 'JavaScript':
    case 'TypeScript':
    default:
      if (hasPackageJson || language === null || language === 'JavaScript' || language === 'TypeScript') {
        out.push(...NODE_CATEGORIES);
      }
      break;
  }
  out.push(...GENERAL_CATEGORIES);
  return out;
}

export function checkGitignore(tree: RepoTree, language: string | null): CheckResult {
  const text = tree['.gitignore']?.text ?? null;
  const lines = text === null ? [] : text.split('\n').map((l) => l.trim()).filter((l) => l.length > 0 && !l.startsWith('#'));

  if (text === null) {
    return {
      id: 'gitignore',
      score: 0,
      subGrades: ['security', 'architecture'],
      weight: 0.25,
      detail: { exists: false, lines: 0, covers: [], ignoresEnvFiles: false },
      hotspots: [
        {
          file: '.gitignore',
          message: '.gitignore missing',
          fix: 'add .gitignore for node_modules, dist, and .env',
        },
      ],
    };
  }

  const hasPackageJson = tree['package.json'] !== undefined;
  const joined = lines.join('\n');
  const allCats = categoriesFor(language, hasPackageJson);
  const covers = allCats.filter((c) => c.re.test(joined)).map((c) => c.name);
  const envRe = /(^|\s)\.env(\.\*|\*|(\.\w+)?)?$/m;
  const ignoresEnvFiles = envRe.test(joined);

  let score = 40; // present
  score += Math.min(3, covers.length) * 20;
  if (ignoresEnvFiles) score += 10;

  // A stub .gitignore (just .DS_Store) caps at 30.
  const isStub = lines.length <= 2 && covers.length <= 1 && covers[0] === 'os artifacts';
  if (isStub) score = Math.min(score, 30);
  score = clampScore(score);

  const hotspots: CheckResult['hotspots'] = ignoresEnvFiles
    ? undefined
    : [
        {
          file: '.gitignore',
          message: '.env files not ignored',
          fix: 'add `.env*` to .gitignore',
        },
      ];

  return {
    id: 'gitignore',
    score,
    subGrades: ['security', 'architecture'],
    weight: 0.25,
    detail: { exists: true, lines: lines.length, covers, ignoresEnvFiles },
    hotspots,
  };
}
