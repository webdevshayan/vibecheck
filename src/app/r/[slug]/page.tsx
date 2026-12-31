import type { Metadata } from 'next';
import { notFound, redirect } from 'next/navigation';
import { ensureSchema } from '@/lib/db/client';
import { getReviewBySlug } from '@/lib/db/reviews';
import { isValidSlug } from '@/lib/slug';
import { computeReportCard } from '@/lib/report-card/engine';
import { deriveHotspots } from '@/lib/report-card/hotspots';
import { deriveStrengths } from '@/lib/report-card/strengths';
import { CHECK_LABELS } from '@/lib/checks';
import { validateSummary } from '@/lib/llm/schema';
import type { AnyCheckResult, ReportCard } from '@/lib/report-card/types';
import { ReportCard as ReportCardView } from '@/components/ReportCard';

export const dynamic = 'force-dynamic';

/**
 * /r/{slug} — public share page (docs/api.md §1). Pure RSC reading by slug;
 * done reviews render the card, anything else routes back to /review/{id}.
 */
export default async function SharePage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  if (!isValidSlug(slug)) notFound();

  await ensureSchema();
  const row = await getReviewBySlug(slug);
  if (!row) notFound();
  if (row.status !== 'done') {
    redirect(`/review/${row.id}`);
  }

  const card = parseGrades(row.grades);
  if (!card) notFound(); // done row without parsable grades → 404 (corrupt data guard)

  const findings = parseFindings(row.findings);
  const treePathAllowlist = collectKnownPaths(findings);
  const { checkRows } = computeReportCard(findings);
  const llmSummary = parseSummary(row.llmSummary, treePathAllowlist);
  const hotspots = llmSummary?.hotspots.length ? llmSummary.hotspots : deriveHotspots(findings);
  const strengths = llmSummary?.strengths.length ? llmSummary.strengths : deriveStrengths(findings, CHECK_LABELS);

  return (
    <div className="flex flex-col gap-6 py-8">
      <ReportCardView
        repoFullName={`${row.owner}/${row.name}`}
        card={card}
        checkRows={checkRows}
        checkLabels={CHECK_LABELS as unknown as Record<string, string>}
        hotspots={hotspots}
        strengths={strengths}
        blurb={llmSummary?.blurb ?? null}
      />
      <p className="text-center text-xs text-slate-500">
        Graded by VibeCheck · commit {row.sha.slice(0, 12)}
      </p>
    </div>
  );
}

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const { slug } = await params;
  await ensureSchema();
  const row = await getReviewBySlug(slug);
  if (!row || row.status !== 'done') return { title: 'VibeCheck' };

  const card = parseGrades(row.grades);
  const findings = parseFindings(row.findings);
  const llmSummary = parseSummary(row.llmSummary, collectKnownPaths(findings));
  const title = `${row.owner}/${row.name} graded ${card ? card.overall.letter : '—'} on VibeCheck`;
  const description = llmSummary?.blurb ?? `Overall grade ${card?.overall.letter ?? '—'} with Security, Tests, Docs and Architecture sub-grades.`;
  const ogParams = card ? buildOgParams(card) : '';

  return {
    title,
    description,
    // Public report pages are the SEO surface: canonical self-reference so a
    // slug is indexed exactly once; progress pages stay out (robots.ts).
    alternates: { canonical: `/r/${slug}` },
    robots: { index: true, follow: true },
    openGraph: {
      type: 'website',
      url: `/r/${slug}`,
      siteName: 'VibeCheck',
      title,
      description,
      images: [`/r/${slug}/opengraph-image${ogParams}`],
    },
    twitter: {
      card: 'summary_large_image',
      title,
      description,
      images: [`/r/${slug}/opengraph-image${ogParams}`],
    },
  };
}

function parseGrades(json: string | null): ReportCard | null {
  if (!json) return null;
  try {
    const parsed = JSON.parse(json) as Partial<ReportCard>;
    for (const key of ['overall', 'security', 'tests', 'docs', 'architecture'] as const) {
      const g = parsed[key];
      if (!g || typeof g.score !== 'number' || !/^[A-F]$/.test(g.letter ?? '')) return null;
    }
    return parsed as ReportCard;
  } catch {
    return null;
  }
}

function parseFindings(json: string | null): AnyCheckResult[] {
  if (!json) return [];
  try {
    const parsed = JSON.parse(json) as unknown;
    return Array.isArray(parsed) ? (parsed as AnyCheckResult[]) : [];
  } catch {
    return [];
  }
}

function parseSummary(json: string | null, allowedPaths: ReadonlySet<string>) {
  if (!json) return null;
  try {
    const parsed = JSON.parse(json) as unknown;
    return validateSummary(parsed, allowedPaths);
  } catch {
    return null;
  }
}

/** Hotspot allowlist: every path the engine ever produced (security.md §5.3). */
function collectKnownPaths(findings: AnyCheckResult[]): Set<string> {
  const paths = new Set<string>();
  for (const f of findings) {
    if ('na' in f && f.na) continue;
    const detail = (f as { detail?: Record<string, unknown> }).detail ?? {};
    collectFromDetail(detail, paths);
    for (const h of (f as { hotspots?: Array<{ file?: unknown }> }).hotspots ?? []) {
      if (typeof h.file === 'string' && h.file !== '.' && h.file !== '') paths.add(h.file);
    }
  }
  return paths;
}

function collectFromDetail(detail: Record<string, unknown>, out: Set<string>): void {
  for (const value of Object.values(detail)) {
    if (typeof value === 'string' && value.includes('/') && !value.includes(' ') && value.length < 300) {
      out.add(value);
    } else if (Array.isArray(value)) {
      for (const item of value) {
        if (typeof item === 'string' && item.includes('/') && !item.includes(' ')) out.add(item);
        else if (item && typeof item === 'object') collectFromDetail(item as Record<string, unknown>, out);
      }
    } else if (value && typeof value === 'object') {
      collectFromDetail(value as Record<string, unknown>, out);
    }
  }
}

function buildOgParams(card: ReportCard): string {
  const params = new URLSearchParams({
    o: card.overall.letter,
    s: `${card.security.letter}${card.tests.letter}${card.docs.letter}${card.architecture.letter}`,
  });
  return `?${params.toString()}`;
}
