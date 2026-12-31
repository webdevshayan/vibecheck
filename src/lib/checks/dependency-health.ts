import { ADVISORIES, type Advisory } from './advisories';
import type { CheckResult, Hotspot, RepoTree } from './types';
import { clampScore, compareSemver, parseSemver, safeParseJson, sortedPaths } from './util';

/**
 * C6 — dependency-health (docs/checks.md). Lockfile presence, version pinning
 * shares and the bundled static advisory list. Sub-grades: security (0.50) +
 * architecture (0.25).
 *
 * Scoring note (docs/checks.md C6): a manifest present starts the stack at 40
 * (the spec's "no manifest at all → 40" marks the manifest-less case); +40
 * lockfile, +20 pinned-share bonus, −15 wildcard penalty, −15 per advisory.
 */
const LOCKFILE_RE = /(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb)$/;

const WILDCARD_RE = /^\*$|^latest$|^[A-Za-z][A-Za-z0-9._-]*$/;
const PINNED_RE = /^\d+\.\d+\.\d+([-+][A-Za-z0-9.-]+)?$/;
const CARET_RE = /^[~^]\d+\.\d+/;

interface DepStats {
  total: number;
  pinned: number;
  caret: number;
  wildcard: number;
  versions: Map<string, string>;
}

function collectJsDeps(tree: RepoTree): { stats: DepStats; manifestPaths: string[] } {
  const stats: DepStats = { total: 0, pinned: 0, caret: 0, wildcard: 0, versions: new Map() };
  const manifestPaths: string[] = [];
  for (const path of sortedPaths(tree)) {
    if (!path.endsWith('package.json')) continue;
    if (path !== 'package.json' && !/^[^/]+\/package\.json$/.test(path)) continue;
    const parsed = safeParseJson(tree[path]?.text ?? null);
    if (!parsed) continue;
    manifestPaths.push(path);
    for (const key of ['dependencies', 'devDependencies'] as const) {
      const deps = parsed[key] as Record<string, unknown> | undefined;
      if (!deps) continue;
      for (const [pkg, rawVersion] of Object.entries(deps)) {
        const version = typeof rawVersion === 'string' ? rawVersion : '';
        if (version === '' || pkg.startsWith('@types/')) continue;
        stats.total += 1;
        if (PINNED_RE.test(version)) stats.pinned += 1;
        else if (CARET_RE.test(version)) stats.caret += 1;
        else if (WILDCARD_RE.test(version)) stats.wildcard += 1;
        if (!stats.versions.has(pkg)) stats.versions.set(pkg, version);
      }
    }
  }
  return { stats, manifestPaths };
}

function advisoryHits(stats: DepStats): Array<Advisory & { version: string | null }> {
  const hits: Array<Advisory & { version: string | null }> = [];
  for (const advisory of ADVISORIES) {
    const version = stats.versions.get(advisory.pkg) ?? null;
    if (version === null) continue;
    if (advisory.maxVersion) {
      const parsed = parseSemver(version);
      // Only flag vulnerable ranges when the version is parseable (docs/checks.md C6).
      if (!parsed || compareSemver(parsed, advisory.maxVersion) >= 0) continue;
    }
    hits.push({ ...advisory, version });
  }
  return hits;
}

function nonJsManifests(tree: RepoTree): string[] {
  return sortedPaths(tree).filter((p) =>
    /(^|\/)(requirements[^/]*\.txt|pyproject\.toml|Cargo\.toml|go\.mod)$/.test(p),
  );
}

export function checkDependencyHealth(tree: RepoTree): CheckResult {
  const paths = sortedPaths(tree);
  const lockfile = paths.find((p) => LOCKFILE_RE.test(p)) ?? null;
  const { stats, manifestPaths } = collectJsDeps(tree);
  const otherManifests = nonJsManifests(tree);
  const hasManifest = manifestPaths.length > 0 || otherManifests.length > 0;

  if (!hasManifest) {
    return {
      id: 'dependency-health',
      score: 40,
      subGrades: ['security', 'architecture'],
      weight: 0.5,
      detail: {
        manifest: false,
        lockfile: null,
        total: 0,
        pinned: 0,
        caret: 0,
        wildcard: 0,
        advisories: [],
      },
    };
  }

  const hits = advisoryHits(stats);
  const pinnedShare = stats.total === 0 ? 0 : (stats.pinned + stats.caret) / stats.total;
  const wildcardShare = stats.total === 0 ? 0 : stats.wildcard / stats.total;

  let score = 40;
  if (lockfile) score += 40;
  if (pinnedShare >= 0.8 && stats.total > 0) score += 20;
  if (wildcardShare > 0.1 && stats.total > 0) score -= 15;
  score -= hits.length * 15;
  score = clampScore(score);

  const hotspots: Hotspot[] = [];
  const manifestRef = manifestPaths[0] ?? otherManifests[0] ?? 'package.json';
  for (const hit of hits.slice(0, 2)) {
    hotspots.push({
      file: manifestRef,
      message: `"${hit.pkg}" is deprecated/vulnerable`,
      fix: hit.fix,
    });
  }
  if (wildcardShare > 0.1 && hotspots.length < 2) {
    hotspots.push({
      file: manifestRef,
      message: `${Math.round(wildcardShare * 100)}% of deps are unpinned`,
      fix: 'pin ranges or commit a lockfile',
    });
  }

  return {
    id: 'dependency-health',
    score,
    subGrades: ['security', 'architecture'],
    weight: 0.5,
    detail: {
      manifest: true,
      lockfile,
      total: stats.total,
      pinned: stats.pinned,
      caret: stats.caret,
      wildcard: stats.wildcard,
      advisories: hits.map((h) => ({ pkg: h.pkg, reason: h.reason })),
    },
    hotspots,
  };
}
