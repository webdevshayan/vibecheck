import { ImageResponse } from 'next/og';

/**
 * OG image route (docs/api.md §3 / architecture.md §7).
 * Edge runtime, 1200×630, deterministic: same slug+grades → same pixels.
 * No DB, no GitHub API, no LLM on the edge — grade letters arrive via
 * searchParams set by the share page's generateMetadata (architecture.md §7).
 * Bare fetches (no params) render a generic deterministic card.
 */
export const runtime = 'edge';

const SIZE = { width: 1200, height: 630 };

const LETTER_COLORS: Record<string, string> = {
  A: '#22c55e',
  B: '#84cc16',
  C: '#eab308',
  D: '#f97316',
  E: '#ef4444',
  F: '#dc2626',
};

function colorFor(letter: string): string {
  return LETTER_COLORS[letter] ?? '#94a3b8';
}

function Tile({ label, letter }: { label: string; letter: string }) {
  const color = colorFor(letter);
  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        gap: 6,
        border: '1px solid #27324a',
        borderRadius: 14,
        padding: '14px 20px',
        backgroundColor: '#0f172acc',
      }}
    >
      <div style={{ fontSize: 13, color: '#94a3b8', letterSpacing: 2 }}>{label}</div>
      <div style={{ fontSize: 40, fontWeight: 800, color }}>{letter}</div>
    </div>
  );
}

export async function GET(
  request: Request,
  { params }: { params: Promise<{ slug: string }> },
): Promise<Response> {
  const { slug } = await params;
  const url = new URL(request.url);
  const overall = (url.searchParams.get('o') ?? '').slice(0, 1).toUpperCase();
  const subLetters = url.searchParams.get('s') ?? '????';
  const letterAt = (i: number): string => (subLetters[i] ?? '?').toUpperCase();
  const sec = letterAt(0);
  const tests = letterAt(1);
  const docs = letterAt(2);
  const arch = letterAt(3);
  const knownOverall = /^[A-F]$/.test(overall);
  const overallLetter = knownOverall ? overall : '?';
  const overallColor = knownOverall ? colorFor(overallLetter) : '#38bdf8';

  return new ImageResponse(
    (
      <div
        style={{
          width: '100%',
          height: '100%',
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'space-between',
          padding: 48,
          backgroundColor: '#0b0f17',
          backgroundImage:
            'linear-gradient(135deg, #0b0f17 0%, #0e1729 55%, #111d36 100%)',
          color: '#e2e8f0',
          fontFamily: 'sans-serif',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
            <div
              style={{
                padding: '6px 14px',
                borderRadius: 10,
                background: 'linear-gradient(135deg, #38bdf8, #a78bfa)',
                color: '#000',
                fontWeight: 800,
                fontSize: 24,
              }}
            >
              vibe
            </div>
            <div style={{ fontSize: 26, fontWeight: 700 }}>check</div>
          </div>
          <div style={{ fontSize: 18, color: '#64748b' }}>repo report card</div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 36 }}>
          <div
            style={{
              display: 'flex',
              width: 220,
              height: 220,
              borderRadius: 28,
              border: `3px solid ${overallColor}66`,
              backgroundColor: `${overallColor}1a`,
              alignItems: 'center',
              justifyContent: 'center',
              fontSize: 150,
              fontWeight: 900,
              color: overallColor,
            }}
          >
            {overallLetter}
          </div>
          <div style={{ display: 'flex', gap: 14 }}>
            <Tile label="SECURITY" letter={sec} />
            <Tile label="TESTS" letter={tests} />
            <Tile label="DOCS" letter={docs} />
            <Tile label="ARCH" letter={arch} />
          </div>
        </div>

        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end' }}>
          <div style={{ fontSize: 18, color: '#64748b' }}>{`slug: ${slug}`}</div>
          <div style={{ fontSize: 18, color: '#64748b' }}>9 deterministic checks · grades A–F</div>
        </div>
      </div>
    ),
    {
      ...SIZE,
      headers: {
        // Grades are immutable per slug (docs/api.md §3).
        'Cache-Control': 'public, max-age=86400, immutable',
      },
    },
  );
}
