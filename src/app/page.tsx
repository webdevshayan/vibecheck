import { ReviewForm } from '@/components/ReviewForm';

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
    body: 'Tests, CI, README, license, .gitignore, dependency health, TODO density, hygiene, recency.',
  },
  {
    n: '4',
    title: 'You get a report card',
    body: 'Overall A–F, 4 sub-grades, 3 hot spots (file:line + fix), 3 strengths. Shareable at /r/{slug}.',
  },
] as const;

export default function Home() {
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
