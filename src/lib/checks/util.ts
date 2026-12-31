import type { RepoTree, TreeEntry } from './types';

/** Deterministic file listing (byte-identical across runs — docs/checks.md §12). */
export function sortedPaths(tree: RepoTree): string[] {
  return Object.keys(tree).sort();
}

export function segments(path: string): string[] {
  return path.split('/').filter((s) => s.length > 0);
}

export function fileText(tree: RepoTree, path: string): string | null {
  const entry: TreeEntry | undefined = tree[path];
  return entry?.text ?? null;
}

/** Root-level file lookup, case-insensitive, with a preference order. */
export function findRootFile(tree: RepoTree, candidates: string[]): string | null {
  const rootFiles = sortedPaths(tree).filter((p) => !p.includes('/'));
  for (const candidate of candidates) {
    const hit = rootFiles.find((f) => f.toLowerCase() === candidate.toLowerCase());
    if (hit) return hit;
  }
  return null;
}

export function safeParseJson(text: string | null): Record<string, unknown> | null {
  if (!text) return null;
  try {
    const parsed: unknown = JSON.parse(text);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return null;
  } catch {
    return null;
  }
}

export function clampScore(value: number): number {
  return Math.max(0, Math.min(100, Math.round(value)));
}

export function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

/** Cheap semver-ish parse: returns [major, minor, patch] or null. */
export function parseSemver(version: string): [number, number, number] | null {
  const match = /^v?(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/.exec(version.trim());
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

export function compareSemver(a: [number, number, number], b: [number, number, number]): number {
  for (let i = 0; i < 3; i++) {
    const ai = a[i] ?? 0;
    const bi = b[i] ?? 0;
    if (ai !== bi) return ai - bi;
  }
  return 0;
}
