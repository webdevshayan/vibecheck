import { FlatCompat } from '@eslint/eslintrc';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = path.dirname(fileURLToPath(import.meta.url));
const compat = new FlatCompat({ baseDirectory: dir });

const config = [
  {
    ignores: ['.next/**', 'node_modules/**', 'data/**', 'drizzle/**', '.vercel/**', 'next-env.d.ts'],
  },
  ...compat.extends('next/core-web-vitals', 'next/typescript'),
  {
    rules: {
      // security.md §5.3: never render LLM output (or anything else) as raw HTML.
      'react/no-danger': 'error',
      // Test mocks accept unused leading-underscore params by convention.
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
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
              group: ['@/*', '../github/**', '../db/**', '../llm/**', '../checks/**', '../review/**', '../config*'],
              message:
                'lib/report-card must not import other lib/ modules (docs/architecture.md §3, Beacon-vendorable).',
            },
            {
              group: ['next/*', 'react', 'react-dom', 'zod', 'drizzle-orm*', '@libsql/*', '@vercel/*'],
              message:
                'lib/report-card is a zero-dependency module (docs/architecture.md §3); the module-graph unit test enforces this exhaustively.',
            },
          ],
        },
      ],
    },
  },
];

export default config;
