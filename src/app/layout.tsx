import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import Link from 'next/link';
import { headers } from 'next/headers';
import { getAppConfig } from '@/lib/config';
import './globals.css';

const siteUrl = getAppConfig().siteUrl;

export const metadata: Metadata = {
  // metadataBase resolves the relative canonical/OG/Twitter URLs below —
  // without it Next.js emits a build warning and emits relative og:image URLs
  // that scrapers cannot follow.
  metadataBase: new URL(siteUrl),
  title: {
    default: 'VibeCheck — instant repo report cards',
    template: '%s | VibeCheck',
  },
  description:
    'Paste a public GitHub repo URL and get a grade A–F plus Security / Tests / Docs / Architecture sub-grades, 3 hot spots and 3 strengths.',
  openGraph: {
    type: 'website',
    siteName: 'VibeCheck',
    url: siteUrl,
    title: 'VibeCheck — instant repo report cards',
    description:
      'Paste a public GitHub repo URL and get a grade A–F plus Security / Tests / Docs / Architecture sub-grades, 3 hot spots and 3 strengths.',
  },
  twitter: {
    card: 'summary_large_image',
    title: 'VibeCheck — instant repo report cards',
    description:
      'Paste a public GitHub repo URL and get a grade A–F plus Security / Tests / Docs / Architecture sub-grades, 3 hot spots and 3 strengths.',
  },
  robots: { index: true, follow: true },
};

export default async function RootLayout({ children }: { children: ReactNode }) {
  // proxy.ts issues the per-request CSP nonce and mirrors it into the request
  // headers. Reading the request headers here opts every page route (including
  // /_not-found) into dynamic rendering — static HTML would carry nonce-less
  // inline bootstrap scripts that the nonce-based script-src blocks. Next.js
  // stamps the nonce from the CSP request header onto its own script tags;
  // hand `headers().get('x-nonce')` to any <Script> component added later.
  await headers();
  return (
    <html lang="en">
      <body className="min-h-screen bg-[#0b0f17] font-sans text-slate-100 antialiased">
        <div className="mx-auto flex min-h-screen max-w-5xl flex-col px-4">
          <header className="flex items-center justify-between py-6">
            <Link href="/" className="flex items-center gap-2 text-lg font-bold tracking-tight">
              <span className="rounded-lg bg-gradient-to-br from-sky-400 to-violet-500 px-2 py-1 text-black">
                vibe
              </span>
              check
            </Link>
            <nav className="text-sm text-slate-400">
              <a
                href="https://github.com/webdevshayan/vibecheck"
                className="hover:text-slate-200"
                rel="noreferrer noopener"
              >
                source ↗
              </a>
            </nav>
          </header>
          <main className="flex-1">{children}</main>
          <footer className="py-8 text-center text-xs text-slate-500">
            Grades run on 9 deterministic checks — never a git clone, never your code shown.
          </footer>
        </div>
      </body>
    </html>
  );
}
