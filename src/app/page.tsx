import type { Metadata } from 'next';
import { ReviewForm } from '@/components/ReviewForm';
import { ensureSchema } from '@/lib/db/client';
import { listRecentDone } from '@/lib/db/reviews';
import { LETTER_COLORS } from '@/lib/report-card/letters';
import type { GradeLetter, ReportCard } from '@/lib/report-card/types';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  alternates: { canonical: '/' },
};

/**
 * The landing route also dispatches the submitReview server action (POST) and
 * runs the whole pipeline via after() — raise the function duration from the
 * ~10s default to the documented 60s budget (docs/architecture.md §6).
 */
export const maxDuration = 60;

const STEPS = [
  {
    n: '1',
    title: 'Paste a public GitHub URL',
    body: 'We validate it against a strict github.com-only guard — nothing else is ever fetched.',
  },
  {
    n: '2',
    title: 'We pull the tarball via the API',
    body: 'No git clone, no code shown. Size-capped download, traversal-safe extraction.',
  },
  {
    n: '3',
    title: '9 deterministic checks run',
    body: 'Tests, CI, README, license, .gitignore, dependency health, TODO density, repo hygiene, recency.',
  },
  {
    n: '4',
    title: 'You get a report card',
    body: 'Overall A–F, 4 sub-grades, 3 hot spots (file:line + fix), 3 strengths. Shareable at /r/{slug}.',
  },
] as const;

export default async function Home() {
  await ensureSchema();
  let recent: Array<{ slug: string; owner: string; name: string; letter: GradeLetter }> = [];
  try {
    const rows = await listRecentDone(5);
    recent = rows.map((row) => {
      let letter: GradeLetter = 'F';
      try {
        const grades = JSON.parse(row.grades ?? '{}') as Partial<ReportCard>;
        if (grades.overall && /^[A-F]$/.test(grades.overall.letter ?? '')) {
          letter = grades.overall.letter as GradeLetter;
        }
      } catch {
        // keep fallback letter
      }
      return { slug: row.slug ?? '', owner: row.owner, name: row.name, letter };
    });
    recent = recent.filter((r) => r.slug !== '');
  } catch {
    // Landing must render even if the DB hiccups.
    recent = [];
  }

  return (
    <div className="flex flex-col gap-16 pb-10">
      <section className="flex flex-col items-center gap-6 pt-10 text-center">
        <h1 className="max-w-3xl text-4xl font-extrabold tracking-tight sm:text-5xl">
          Instant repo <span className="bg-gradient-to-r from-sky-400 to-violet-400 bg-clip-text text-transparent">report cards</span>
        </h1>
        <p className="max-w-2xl text-balance text-slate-300">
          Paste a public GitHub repo URL and get a grade: overall A–F plus four sub-grades — Security, Tests, Docs,
          Architecture — with 3 concrete hot spots and 3 strengths.
        </p>
        <div className="w-full max-w-2xl pt-2">
          <ReviewForm />
        </div>
      </section>

      {recent.length > 0 ? (
        <section aria-label="Recent public reviews" className="flex flex-col gap-4">
          <h2 className="text-sm font-semibold uppercase tracking-widest text-slate-400">Recent public reviews</h2>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {recent.map((r) => (
              <a
                key={r.slug}
                href={`/r/${r.slug}`}
                className="vc-card flex items-center justify-between px-4 py-3 text-sm hover:border-sky-400/50"
              >
                <span className="truncate text-slate-200">
                  {r.owner}/{r.name}
                </span>
                <span className="ml-3 text-lg font-bold" style={{ color: LETTER_COLORS[r.letter] }}>
                  {r.letter}
                </span>
              </a>
            ))}
          </div>
        </section>
      ) : null}

      <section aria-label="How grading works" className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {STEPS.map((s) => (
          <div key={s.n} className="vc-card flex flex-col gap-2 p-5">
            <span className="text-xs font-bold text-sky-400">STEP {s.n}</span>
            <h2 className="text-sm font-semibold">{s.title}</h2>
            <p className="text-xs leading-relaxed text-slate-400">{s.body}</p>
          </div>
        ))}
      </section>
    </div>
  );
}
