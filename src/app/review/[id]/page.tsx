import type { Metadata } from 'next';
import { notFound, redirect } from 'next/navigation';
import { getReviewById, reconcileStale } from '@/lib/db/reviews';
import { ensureSchema } from '@/lib/db/client';
import { ProgressView, ReviewFailure } from '@/components/ProgressView';

export const dynamic = 'force-dynamic';

// Live progress is a transient per-submission page — never index it
// (robots.txt also disallows /review/; this is the belt to its braces).
export const metadata: Metadata = {
  robots: { index: false, follow: false },
};

// Retry submissions post through the landing page, but keep this segment at the
// documented budget too (the poller's reconciliation and action calls land here).
export const maxDuration = 60;

/**
 * /review/{id} — live progress (docs/api.md §1). RSC reads the row; done →
 * redirect to /r/{slug}; failed → safe error; otherwise the client poller.
 */
export default async function ReviewPage({ params }: { params: Promise<{ id: string }> }) {
  const { id: rawId } = await params;
  const id = Number(rawId);
  if (!Number.isInteger(id) || id <= 0 || !/^\d+$/.test(rawId)) notFound();

  await ensureSchema();
  const row = await getReviewById(id);
  if (!row) notFound();

  const current = await reconcileStale(row);

  if (current.status === 'done') {
    redirect(`/r/${current.slug ?? ''}`);
  }

  return (
    <div className="flex flex-col gap-8 py-10">
      <header className="flex flex-col gap-2">
        <p className="text-xs font-semibold uppercase tracking-widest text-slate-400">Grading</p>
        <h1 className="text-2xl font-bold">
          {current.owner}/{current.name}
        </h1>
        <p className="text-xs text-slate-500">commit {current.sha.slice(0, 12)}</p>
      </header>

      {current.status === 'failed' ? (
        <ReviewFailure error={current.error} />
      ) : (
        <ProgressView id={current.id} initialStatus={current.status} />
      )}
    </div>
  );
}
