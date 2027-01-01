import type { NextConfig } from 'next';

/**
 * Security headers applied to every route (security review 2026-12, attack #7:
 * the app shipped without CSP/X-Frame-Options/X-Content-Type-Options/etc).
 *
 * CSP notes:
 * - script-src/style-src keep 'unsafe-inline' because the App Router inlines
 *   flight-data bootstrap scripts and React emits inline style attributes;
 *   a nonce would require middleware and is tracked as future hardening.
 * - frame-ancestors 'none' (+ X-Frame-Options: DENY) blocks clickjacking of
 *   the form and public report pages.
 * - form-action/connect-src 'self' match the app's only first-party flows
 *   (server actions); no external origins are ever contacted by the client.
 */
const securityHeaders = [
  {
    key: 'Content-Security-Policy',
    value: [
      "default-src 'self'",
      "script-src 'self' 'unsafe-inline'",
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data:",
      "font-src 'self'",
      "connect-src 'self'",
      "form-action 'self'",
      "frame-ancestors 'none'",
      "base-uri 'self'",
      "object-src 'none'",
    ].join('; '),
  },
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
