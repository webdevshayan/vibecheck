import type { NextConfig } from 'next';

/**
 * Security headers applied to every route (security review 2026-12, attack #7:
 * the app shipped without CSP/X-Frame-Options/X-Content-Type-Options/etc).
 *
 * CSP note: the Content-Security-Policy moved out of this static list into
 * src/proxy.ts — script-src now uses a per-request nonce + 'strict-dynamic'
 * instead of 'unsafe-inline', and a per-request header can only be issued by
 * the proxy. A static CSP kept here would arrive as a second header and
 * intersect with the proxy's policy, blocking its nonce'd scripts. These
 * headers remain as fallbacks for routes the proxy matcher skips (static
 * assets under /_next, image optimizer, favicon, /api JSON).
 *
 * frame-ancestors 'none' (+ X-Frame-Options: DENY) blocks clickjacking of
 * the form and public report pages. form-action/connect-src 'self' match the
 * app's only first-party flows (server actions); no external origins are ever
 * contacted by the client.
 */
const securityHeaders = [
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=(), payment=(), usb=()' },
  { key: 'Strict-Transport-Security', value: 'max-age=63072000; includeSubDomains; preload' },
];

const nextConfig: NextConfig = {
  // Fail the build on type errors — CI depends on this.
  // (ESLint no longer runs during `next build` in Next 16; CI runs `npm run lint` directly.)
  typescript: { ignoreBuildErrors: false },
  poweredByHeader: false,
  async headers() {
    return [{ source: '/:path*', headers: securityHeaders }];
  },
};

export default nextConfig;
