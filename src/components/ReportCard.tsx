import type { CheckRow, GradeLetter, ReportCard, SubGradeKey } from '@/lib/report-card/types';
import { LETTER_COLORS } from '@/lib/report-card/letters';
import type { Hotspot } from '@/lib/report-card/types';

const SUB_LABELS: Record<SubGradeKey, string> = {
  security: 'Security',
  tests: 'Tests',
  docs: 'Docs',
  architecture: 'Architecture',
};

function LetterBadge({ letter, size = 'md' }: { letter: GradeLetter; size?: 'md' | 'lg' }) {
  const cls =
    size === 'lg'
      ? 'flex h-28 w-28 items-center justify-center rounded-3xl text-6xl font-black'
      : 'flex h-12 w-12 items-center justify-center rounded-xl text-2xl font-bold';
  return (
    <span
      className={cls}
      style={{ color: LETTER_COLORS[letter], backgroundColor: `${LETTER_COLORS[letter]}1a`, border: `1px solid ${LETTER_COLORS[letter]}55` }}
    >
      {letter}
    </span>
  );
}

function ScoreBar({ score, letter }: { score: number; letter: GradeLetter }) {
  return (
    <div className="h-2 w-full overflow-hidden rounded-full bg-slate-800">
      <div
        className="h-full rounded-full"
        style={{ width: `${Math.max(0, Math.min(100, score))}%`, backgroundColor: LETTER_COLORS[letter] }}
      />
    </div>
  );
}

export function ReportCard({
  repoFullName,
  card,
  checkRows,
  checkLabels,
  hotspots,
  strengths,
  blurb,
}: {
  repoFullName: string;
  card: ReportCard;
  checkRows: CheckRow[];
  checkLabels: Record<string, string>;
  hotspots: Hotspot[];
  strengths: string[];
  blurb: string | null;
}) {
  return (
    <article className="vc-card flex flex-col gap-8 p-6 sm:p-10">
      <header className="flex flex-col gap-6 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-col gap-1">
          <p className="text-xs font-semibold uppercase tracking-widest text-slate-400">Repo report card</p>
          <h1 className="text-2xl font-bold sm:text-3xl">{repoFullName}</h1>
          {blurb ? <p className="max-w-xl text-sm leading-relaxed text-slate-300">{blurb}</p> : null}
        </div>
        <div className="flex items-center gap-4">
          <LetterBadge letter={card.overall.letter} size="lg" />
          <div className="flex flex-col gap-1">
            <span className="text-3xl font-bold">{Math.round(card.overall.score)}</span>
            <span className="text-xs text-slate-400">overall / 100</span>
          </div>
        </div>
      </header>

      <section aria-label="Sub-grades" className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {(Object.keys(SUB_LABELS) as SubGradeKey[]).map((key) => (
          <div key={key} className="flex flex-col gap-2 rounded-xl border border-slate-800 p-4">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold uppercase tracking-wide text-slate-400">{SUB_LABELS[key]}</span>
              <LetterBadge letter={card[key].letter} />
            </div>
            <span className="text-sm text-slate-300">{Math.round(card[key].score)}/100</span>
            <ScoreBar score={card[key].score} letter={card[key].letter} />
          </div>
        ))}
      </section>

      <section aria-label="Hot spots" className="flex flex-col gap-3">
        <h2 className="text-sm font-semibold uppercase tracking-widest text-slate-400">Hot spots</h2>
        {hotspots.length === 0 ? (
          <p className="text-sm text-slate-400">No urgent hot spots — the low scores above are where to start.</p>
        ) : (
          hotspots.map((h, i) => (
            <div key={`${h.file}-${i}`} className="rounded-xl border border-amber-400/25 bg-amber-400/5 p-4">
              <p className="font-mono text-xs text-amber-200">
                {h.file}
                {h.line ? `:${h.line}` : ''} — {h.message}
              </p>
              <p className="mt-1 text-xs text-slate-300">Fix: {h.fix}</p>
            </div>
          ))
        )}
      </section>

      {strengths.length > 0 ? (
        <section aria-label="Strengths" className="flex flex-col gap-3">
          <h2 className="text-sm font-semibold uppercase tracking-widest text-slate-400">Strengths</h2>
          <ul className="flex flex-col gap-2">
            {strengths.map((s, i) => (
              <li key={i} className="rounded-xl border border-emerald-400/25 bg-emerald-400/5 px-4 py-2 text-sm text-emerald-100">
                {s}
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <section aria-label="Findings" className="flex flex-col gap-3">
        <h2 className="text-sm font-semibold uppercase tracking-widest text-slate-400">All 9 checks</h2>
        <table className="w-full text-left text-sm">
          <thead>
            <tr className="text-xs uppercase tracking-wide text-slate-500">
              <th className="py-2">Check</th>
              <th className="py-2">Score</th>
              <th className="py-2">Grade</th>
            </tr>
          </thead>
          <tbody>
            {checkRows.map((row) => (
              <tr key={row.id} className={row.na ? 'text-slate-500' : 'text-slate-200'}>
                <td className="py-2">{checkLabels[row.id] ?? row.id}</td>
                <td className="py-2">
                  {row.na ? (
                    <span title={row.reason ?? 'not applicable'}>N/A{row.reason ? ` — ${row.reason}` : ''}</span>
                  ) : (
                    Math.round(row.score ?? 0)
                  )}
                </td>
                <td className="py-2">
                  {row.letter ? (
                    <span className="font-bold" style={{ color: LETTER_COLORS[row.letter] }}>
                      {row.letter}
                    </span>
                  ) : (
                    '—'
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    </article>
  );
}
