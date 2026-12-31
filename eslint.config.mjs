import { FlatCompat } from '@eslint/eslintrc';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = path.dirname(fileURLToPath(import.meta.url));
const compat = new FlatCompat({ baseDirectory: dir });

export default [
  {
    ignores: ['.next/**', 'node_modules/**', 'data/**', 'drizzle/**', '.vercel/**'],
  },
  ...compat.extends('next/core-web-vitals', 'next/typescript'),
  {
    rules: {
      // security.md §5.3: never render LLM output (or anything else) as raw HTML.
      'react/no-danger': 'error',
    },
  },
  {
    // architecture.md §3: lib/report-card is a self-contained, zero-dependency
    // module (Beacon-vendorable). No imports from other lib/ dirs, the app, or
    // any npm package. Enforced additionally by tests/unit/engine-module-graph.test.ts.
    files: ['src/lib/report-card/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['@/*', '../../*', 'next/*', 'react', 'react-dom', '*'],
              message:
                'lib/report-card is a zero-dependency module (docs/architecture.md §3): only relative imports inside lib/report-card are allowed.',
            },
          ],
        },
      ],
    },
  },
];
