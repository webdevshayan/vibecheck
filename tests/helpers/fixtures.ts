import { gzipSync } from 'node:zlib';
import type { RepoMeta, RepoTree } from '../../src/lib/checks/types';

/** Build a RepoTree from string contents; numbers encode byte size of binary blobs. */
export function makeTree(files: Record<string, string | number>): RepoTree {
  const tree: RepoTree = {};
  for (const [path, value] of Object.entries(files)) {
    if (typeof value === 'number') {
      tree[path] = { bytes: value };
    } else {
      tree[path] = { bytes: Buffer.byteLength(value, 'utf8'), text: value, lines: value.split('\n').length };
    }
  }
  return tree;
}

export const FIXED_NOW = new Date('2026-06-15T12:00:00Z');

export function makeMeta(overrides: Partial<RepoMeta> = {}): RepoMeta {
  return {
    fullName: 'owner/repo',
    defaultBranch: 'main',
    pushedAt: '2026-06-01T00:00:00Z',
    createdAt: '2025-01-01T00:00:00Z',
    language: 'TypeScript',
    stars: 42,
    sizeKb: 300,
    archived: false,
    isPrivate: false,
    licenseSpdx: 'MIT',
    ...overrides,
  };
}

export const MIT_LICENSE_TEXT = `MIT License

Copyright (c) 2026 Example Author

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction.`;

export const GOOD_README = `# sample-repo

![build](https://img.shields.io/badge/build-passing-brightgreen)
![tests](https://img.shields.io/badge/tests-100%25-brightgreen)
![license](https://img.shields.io/badge/license-MIT-blue)

A sample repo used as a deterministic grading fixture. It contains a small,
well-documented TypeScript library with tests, CI and a permissive license.

## Install

\`\`\`bash
npm install sample-repo
\`\`\`

Requires Node 20 or newer. TypeScript types are bundled; no additional
\`@types\` package is needed. The library ships ESM and CJS builds.

## Usage

\`\`\`js
import { hello } from 'sample-repo';
console.log(hello());
\`\`\`

Every function is tree-shakeable, so importing a single helper keeps your
bundle small. See the API section below for the full reference.

## API

| fn | desc |
|---|---|
| hello | returns a greeting |
| bye | returns a farewell |

## Contributing

PRs welcome — see CONTRIBUTING.md. Run \`npm test\` before submitting.

### Setup for contributors

\`\`\`bash
git clone https://github.com/owner/sample-repo
cd sample-repo
npm install
npm test
\`\`\`

### Code style

We use an ESLint config that extends \`next/core-web-vitals\` for the example
app and plain TypeScript rules for the library. Formatting is Prettier with
default options; the CI workflow fails on formatting diffs.

## FAQ

**Does it work in the browser?** Yes — the core module has zero dependencies
and compiles to plain ES2020.

**Can I use it from CommonJS?** Yes, the CJS build is shipped alongside ESM.

**Where do I report security issues?** Open a draft security advisory from
the repository's Security tab; do not file a public issue.

## License

MIT — see LICENSE.
`;

export const SAMPLE_GOOD_FILES: Record<string, string | number> = {
  'package.json': JSON.stringify({
    name: 'sample-repo',
    version: '1.0.0',
    scripts: { test: 'vitest run', build: 'tsc' },
    devDependencies: { vitest: '1.6.0', typescript: '5.4.5' },
    dependencies: { 'left-pad': '1.3.0' },
  }),
  'package-lock.json': '{"lockfileVersion": 3}',
  '.gitignore': 'node_modules/\n.env\n.env.*\ndist/\n.DS_Store\n',
  '.github/workflows/ci.yml': `name: ci
on: [push, pull_request]
jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - run: npm test
      - run: npm run lint
`,
  'README.md': GOOD_README,
  'LICENSE': MIT_LICENSE_TEXT,
  'src/index.ts': 'export function hello(): string {\n  // TODO: add i18n\n  return "hello";\n}\n',
  'src/util.ts': 'export const x = 1;\n',
  'tests/index.test.ts': 'import { hello } from "../src/index";\nimport { expect, test } from "vitest";\ntest("hello", () => expect(hello()).toBe("hello"));\n',
  'tests/util.test.ts': 'test("x", () => {});\n',
};

/** Minimal ustar writer (headers + PAX for >100-char paths), uncompressed. */
export function buildTar(files: Array<{ path: string; data: Buffer | string }>, prefix?: string): Buffer {
  const chunks: Buffer[] = [];
  for (const file of files) {
    const data = Buffer.isBuffer(file.data) ? file.data : Buffer.from(file.data, 'utf8');
    const fullPath = prefix ? `${prefix}/${file.path}` : file.path;

    if (Buffer.byteLength(fullPath, 'utf8') > 100) {
      // PAX extended header for long paths.
      let record = '';
      let len = 0;
      for (let i = 0; i < 5; i++) {
        const candidate = `${Buffer.byteLength(fullPath, 'utf8')} path=${fullPath}\n`;
        const proposed = String(candidate.length + String(candidate.length).length + 1).length;
        len = candidate.length + proposed - String(candidate.length).length;
        record = `${len} path=${fullPath}\n`;
        if (String(len).length === proposed) break;
      }
      chunks.push(headerBlock('pax-headers', Buffer.byteLength(record, 'utf8'), 'x'));
      chunks.push(padded(Buffer.from(record, 'utf8')));
    }

    chunks.push(headerBlock(fullPath, data.length, '0'));
    chunks.push(padded(data));
  }
  chunks.push(Buffer.alloc(1024)); // two zero blocks
  return Buffer.concat(chunks);
}

/** gzip-wrapped tar (the shape the real GitHub tarball endpoint serves). */
export function buildTarGz(files: Array<{ path: string; data: Buffer | string }>, prefix?: string): Buffer {
  return gzipSyncNow(buildTar(files, prefix));
}

/**
 * A network-shaped ReadableStream: body delivered in ~16KB chunks (real
 * GitHub responses stream in many chunks — a single-buffer mock hides
 * chunk-boundary bugs).
 */
export function chunkedBodyStream(buffer: Buffer, chunkSize = 16384): ReadableStream<Uint8Array> {
  let offset = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (offset >= buffer.length) {
        controller.close();
        return;
      }
      controller.enqueue(new Uint8Array(buffer.subarray(offset, Math.min(offset + chunkSize, buffer.length))));
      offset += chunkSize;
    },
  });
}

function padded(data: Buffer): Buffer {
  const rem = data.length % 512;
  return rem === 0 ? data : Buffer.concat([data, Buffer.alloc(512 - rem)]);
}

function headerBlock(name: string, size: number, type: string): Buffer {
  const block = Buffer.alloc(512, 0);
  block.write(name.slice(0, 100), 0, 100, 'utf8');
  block.write('0000644\0', 100, 8, 'utf8');
  block.write('0000000\0', 108, 8, 'utf8');
  block.write('0000000\0', 116, 8, 'utf8');
  block.write(`${size.toString(8).padStart(11, '0')}\0`, 124, 12, 'utf8');
  block.write(`${Math.floor(Date.UTC(2026, 0, 1) / 1000).toString(8).padStart(11, '0')} `, 136, 12, 'utf8');
  block.write('        ', 148, 8, 'utf8'); // checksum placeholder (spaces)
  block.write(type, 156, 1, 'utf8');
  block.write('ustar\0', 257, 6, 'utf8');
  block.write('00', 263, 2, 'utf8');
  block.write('vibecheck', 265, 8, 'utf8');
  block.write('vibecheck', 297, 8, 'utf8');
  let checksum = 0;
  for (let i = 0; i < 512; i++) checksum += block[i] ?? 0;
  block.write(`${checksum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'utf8');
  return block;
}

function gzipSyncNow(data: Buffer): Buffer {
  return gzipSync(data, { level: 1 });
}
