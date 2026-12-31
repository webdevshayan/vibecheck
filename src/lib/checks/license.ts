import type { CheckResult, RepoTree } from './types';
import { findRootFile } from './util';

/**
 * C4 — license (docs/checks.md). Root license file detection + SPDX
 * classification from the first 40 lines, cross-checked against the API.
 * Sub-grades: security (0.25) + docs (0.45).
 */
const LICENSE_CANDIDATES = [
  'LICENSE',
  'LICENSE.md',
  'LICENSE.txt',
  'LICENSE.MIT',
  'LICENCE',
  'LICENCE.md',
  'COPYING',
  'COPYING.txt',
  'UNLICENSE',
];

const FIRST40 = 40;

export function classifyLicense(text: string | null): string | null {
  if (text === null) return null;
  const head = text.split('\n').slice(0, FIRST40).join('\n');

  if (/permission is hereby granted, free of charge/i.test(head)) return 'MIT';
  if (/apache license\s*(?:version)?\s*2/i.test(head)) return 'Apache-2.0';
  if (/gnu general public license/i.test(head)) {
    if (/version 3|gplv?3|gpl-3/i.test(head)) return 'GPL-3.0';
    if (/version 2|gplv?2|gpl-2/i.test(head)) return 'GPL-2.0';
    return 'GPL-3.0';
  }
  if (/isc license|permission to use, copy, modify, and\/or distribute this software for any/i.test(head)) return 'ISC';
  if (/mozilla public license/i.test(head)) return 'MPL-2.0';
  if (/this is free and unencumbered software released into the public domain/i.test(head)) return 'Unlicense';
  if (/cc0 1\.0|creative commons zero/i.test(head)) return 'CC0-1.0';
  if (/redistribution and use in source and binary forms/i.test(head)) {
    const disclaimers = (head.match(/following disclaimer/gi) ?? []).length;
    return disclaimers >= 3 ? 'BSD-3-Clause' : 'BSD-2-Clause';
  }
  return 'custom';
}

const PERMISSIVE = new Set(['MIT', 'ISC', 'BSD-2-Clause', 'BSD-3-Clause', 'Apache-2.0', 'MPL-2.0', 'Unlicense', 'CC0-1.0']);
const COPYLEFT = new Set(['GPL-2.0', 'GPL-3.0']);

export function checkLicense(tree: RepoTree, apiSpdx: string | null): CheckResult {
  const file = findRootFile(tree, LICENSE_CANDIDATES);
  const spdx = classifyLicense(file ? (tree[file]?.text ?? null) : null);

  let score: number;
  if (file === null || spdx === null) {
    score = 0;
  } else if (PERMISSIVE.has(spdx)) {
    score = 100;
  } else if (COPYLEFT.has(spdx)) {
    score = 70;
  } else {
    score = 50; // custom/unknown text
  }

  const mismatch =
    file !== null && spdx !== null && spdx !== 'custom' && apiSpdx !== null && apiSpdx !== 'NOASSERTION'
      ? apiSpdx !== spdx
      : false;

  const hotspots: CheckResult['hotspots'] =
    score === 0
      ? [
          {
            file: 'LICENSE',
            message: 'no LICENSE file',
            fix: 'add an MIT LICENSE file',
          },
        ]
      : undefined;

  return {
    id: 'license',
    score,
    subGrades: ['security', 'docs'],
    weight: 0.25,
    detail: { file, spdx, apiSpdx, mismatch },
    hotspots,
  };
}
