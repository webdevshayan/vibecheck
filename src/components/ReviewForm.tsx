'use client';

import { useActionState, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { submitReview, type SubmitResult } from '@/app/actions';
import { errorCopy } from '@/lib/errors';

const EXAMPLES = ['vercel/next.js', 'expressjs/express', 'sindresorhus/is'];

function initialState(): SubmitResult | null {
  return null;
}

export function ReviewForm() {
  const router = useRouter();
  const [state, formAction, pending] = useActionState<SubmitResult | null, FormData>(
    async (_prev: SubmitResult | null, formData: FormData) =>
      submitReview(String(formData.get('url') ?? '').trim()),
    initialState(),
  );

  useEffect(() => {
    if (state && state.ok) {
      router.push(`/review/${state.id}`);
    }
  }, [state, router]);

  const errorText = state && !state.ok ? errorCopy(state.code, state.detail) : null;

  return (
    <div className="w-full">
      <form action={formAction} className="flex w-full flex-col gap-3 sm:flex-row">
        <input
          type="text"
          name="url"
          required
          placeholder="https://github.com/owner/repo"
          aria-label="Public GitHub repository URL"
          autoComplete="off"
          spellCheck={false}
          className="vc-card flex-1 px-4 py-3 text-sm outline-none placeholder:text-slate-500 focus:border-sky-400/60"
        />
        <button
          type="submit"
          disabled={pending}
          className="rounded-xl bg-gradient-to-br from-sky-400 to-violet-500 px-6 py-3 text-sm font-semibold text-black transition hover:brightness-110 disabled:opacity-50"
        >
          {pending ? 'Grading…' : 'Grade it'}
        </button>
      </form>

      {/* No-JS fallback: navigate to the review page server-side. */}
      {state && state.ok ? (
        <meta httpEquiv="refresh" content={`0;url=/review/${state.id}`} />
      ) : null}

      {errorText ? (
        <p className="mt-3 rounded-lg border border-amber-400/30 bg-amber-400/10 px-3 py-2 text-sm text-amber-200" role="alert">
          {errorText}
        </p>
      ) : null}

      <div className="mt-4 flex flex-wrap items-center gap-2 text-xs text-slate-400">
        <span>Try:</span>
        {EXAMPLES.map((ex) => (
          <ExampleChip key={ex} example={ex} />
        ))}
      </div>
    </div>
  );
}

function ExampleChip({ example }: { example: string }) {
  return (
    <button
      type="submit"
      name="url"
      value={`https://github.com/${example}`}
      className="rounded-full border border-slate-700 px-3 py-1 hover:border-sky-400/60 hover:text-slate-200"
    >
      {example}
    </button>
  );
}
