'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { getReviewStatus } from '@/app/actions';
import { errorCopy, REVIEW_ROW_ERRORS } from '@/lib/errors';

const STAGES = ['validating', 'fetching', 'analyzing', 'summarizing'] as const;
type Stage = (typeof STAGES)[number];

function stageOf(status: string): Stage | 'done' | 'failed' {
  switch (status) {
    case 'pending':
      return 'validating';
    case 'fetching':
    case 'analyzing':
    case 'summarizing':
      return status as Stage;
    case 'done':
      return 'done';
    default:
      return 'failed';
  }
}

/** Row `error` strings are a closed taxonomy; unknown values render as internal. */
function safeRowError(error: string): string {
  return (REVIEW_ROW_ERRORS as readonly string[]).includes(error) ? error : 'internal';
}

export function ProgressView({ id, initialStatus }: { id: number; initialStatus: string }) {
  const router = useRouter();
  const [status, setStatus] = useState<string>(initialStatus);
  const [polls, setPolls] = useState(0);
  const stoppedRef = useRef(false);

  useEffect(() => {
    if (stoppedRef.current) return;
    const terminal = status === 'done' || status === 'failed';
    if (terminal) {
      stoppedRef.current = true;
      // Let the RSC take over: done → redirect to /r/{slug}; failed → error card.
      router.refresh();
      return;
    }
    if (polls >= 60) {
      stoppedRef.current = true; // 90s+ of polling — show the fallback message
      return;
    }
    const delay = polls >= 10 ? 3000 : 1500; // api.md: back off after 10 polls
    const timer = setTimeout(async () => {
      try {
        const result = await getReviewStatus(id);
        if (result) setStatus(result.status);
      } catch {
        // transient — keep polling
      }
      setPolls((p) => p + 1);
    }, delay);
    return () => clearTimeout(timer);
  }, [status, polls, id, router]);

  const stage = stageOf(status);
  const activeIndex = stage === 'done' || stage === 'failed' ? STAGES.length : STAGES.indexOf(stage);

  if (polls >= 60 && stage !== 'done' && stage !== 'failed') {
    return (
      <div className="vc-card p-6 text-center">
        <p className="text-sm text-slate-300">Still working — check back at your share link.</p>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-6">
      <ol className="grid gap-3 sm:grid-cols-4" aria-label="Review progress">
        {STAGES.map((s, i) => (
          <li
            key={s}
            className={`vc-card px-4 py-3 text-xs font-semibold capitalize ${
              i < activeIndex ? 'border-sky-400/60 text-sky-300' : i === activeIndex ? 'text-slate-100' : 'text-slate-500'
            }`}
          >
            {i < activeIndex ? '✓ ' : ''}
            {s}
          </li>
        ))}
      </ol>
      {stage === 'done' ? <p className="text-sm text-slate-300">Done — opening your report card…</p> : null}
    </div>
  );
}

export function ReviewFailure({ error }: { error: string | null }) {
  const code = safeRowError(error ?? 'internal');
  return (
    <div className="flex flex-col gap-4">
      <p className="rounded-lg border border-red-400/30 bg-red-400/10 px-4 py-3 text-sm text-red-200" role="alert">
        {errorCopy(code === 'github_404' ? 'repo_not_found' : code === 'tarball_too_large' ? 'repo_too_large' : code === 'decompression_bomb' ? 'repo_too_large' : code === 'github_quota' ? 'github_quota' : 'internal')}
      </p>
      <RetryButton />
    </div>
  );
}

function RetryButton() {
  return (
    <Link href="/" className="self-start rounded-xl border border-slate-600 px-4 py-2 text-sm hover:border-sky-400/60">
      Try another repo
    </Link>
  );
}
