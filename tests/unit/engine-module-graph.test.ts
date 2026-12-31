import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * The Beacon contract (docs/architecture.md §3): lib/report-card must be
 * self-contained and zero-dependency. This test asserts the module graph —
 * every import specifier in every file must resolve inside lib/report-card.
 */
const MODULE_DIR = join(import.meta.dirname, '..', '..', 'src', 'lib', 'report-card');

function listModuleFiles(): string[] {
  return readdirSync(MODULE_DIR)
    .filter((f) => f.endsWith('.ts'))
    .map((f) => join(MODULE_DIR, f));
}

function importSpecifiers(source: string): string[] {
  const specifiers: string[] = [];
  const importRe = /(?:^|\n)\s*(?:import\s+(?:type\s+)?[\s\S]*?|export\s+(?:type\s+)?[\s\S]*?)\sfrom\s*['"]([^'"]+)['"]/g;
  let match: RegExpExecArray | null;
  while ((match = importRe.exec(source)) !== null) {
    specifiers.push(match[1] ?? '');
  }
  const dynamicRe = /import\(\s*['"]([^'"]+)['"]\s*\)/g;
  while ((match = dynamicRe.exec(source)) !== null) {
    specifiers.push(match[1] ?? '');
  }
  return specifiers;
}

describe('lib/report-card module graph (issue #22)', () => {
  const files = listModuleFiles();

  it('contains the expected vendored set', () => {
    const names = files.map((f) => f.split('/').pop()).sort();
    expect(names).toEqual(['engine.ts', 'hotspots.ts', 'letters.ts', 'strengths.ts', 'types.ts']);
  });

  it.each(files.map((f) => [f.split('/').pop() ?? f, f] as const))('%s imports only from inside the module', (_name, file) => {
    const source = readFileSync(file, 'utf8');
    const specifiers = importSpecifiers(source);
    for (const spec of specifiers) {
      // Only relative imports that stay within lib/report-card are allowed.
      expect(spec, `${file} imports '${spec}'`).toMatch(/^\.\//);
      expect(spec.startsWith('../'), `${file} escapes via '${spec}'`).toBe(false);
    }
  });

  it('engine + letters + types have zero npm-package imports anywhere in the directory', () => {
    const allSpecifiers = files.flatMap((f) => importSpecifiers(readFileSync(f, 'utf8')));
    const bareImports = allSpecifiers.filter((s) => !s.startsWith('.'));
    expect(bareImports).toEqual([]);
  });

  it('engine does not reference the filesystem, network, clock, or env', () => {
    const source = ['engine.ts', 'letters.ts', 'types.ts', 'hotspots.ts', 'strengths.ts']
      .map((f) => readFileSync(join(MODULE_DIR, f), 'utf8'))
      .join('\n');
    expect(source).not.toMatch(/process\.env/);
    expect(source).not.toMatch(/require\(/);
    expect(source).not.toMatch(/fetch\(/);
    expect(source).not.toMatch(/readFileSync|writeFileSync/);
    expect(source).not.toMatch(/Date\.now\(\)|new Date\(\)/);
  });
});
