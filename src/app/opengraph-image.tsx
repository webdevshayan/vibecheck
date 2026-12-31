import { ImageResponse } from 'next/og';

/**
 * Root OG image (SEO review 2026-12): gives the landing page a default
 * `og:image` via Next's file convention. Static and deterministic — no DB,
 * no request params (per-slug cards live at /r/[slug]/opengraph-image).
 */
export const runtime = 'edge';
export const size = { width: 1200, height: 630 };
export const contentType = 'image/png';
export const alt = 'VibeCheck — instant repo report cards';

export default function OpengraphImage() {
  return new ImageResponse(
    (
      <div
        style={{
          width: '100%',
          height: '100%',
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'space-between',
          padding: 64,
          backgroundColor: '#0b0f17',
          backgroundImage: 'linear-gradient(135deg, #0b0f17 0%, #0e1729 55%, #111d36 100%)',
          color: '#e2e8f0',
          fontFamily: 'sans-serif',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
          <div
            style={{
              padding: '6px 14px',
              borderRadius: 10,
              background: 'linear-gradient(135deg, #38bdf8, #a78bfa)',
              color: '#000',
              fontWeight: 800,
              fontSize: 28,
            }}
          >
            vibe
          </div>
          <div style={{ fontSize: 30, fontWeight: 700 }}>check</div>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
          <div style={{ display: 'flex', fontSize: 84, fontWeight: 900, letterSpacing: -2 }}>
            Instant repo report cards
          </div>
          <div style={{ display: 'flex', fontSize: 30, color: '#94a3b8' }}>
            Overall A–F plus Security · Tests · Docs · Architecture sub-grades
          </div>
        </div>

        <div style={{ display: 'flex', gap: 16 }}>
          {['A', 'B', 'C', 'F'].map((letter, i) => (
            <div
              key={letter}
              style={{
                display: 'flex',
                width: 110,
                height: 110,
                borderRadius: 20,
                border: '2px solid #27324a',
                backgroundColor: '#0f172acc',
                alignItems: 'center',
                justifyContent: 'center',
                fontSize: 56,
                fontWeight: 800,
                color: ['#22c55e', '#84cc16', '#eab308', '#dc2626'][i],
              }}
            >
              {letter}
            </div>
          ))}
        </div>
      </div>
    ),
    size,
  );
}
