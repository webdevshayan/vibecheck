import { NextRequest, NextResponse } from 'next/server';

/**
 * Per-request CSP nonce (security review follow-up: script-src shipped with
 * 'unsafe-inline' because the App Router inlines flight-data bootstrap
 * scripts). The proxy generates an unguessable nonce per request, puts it in
 * the CSP (with 'strict-dynamic' so Next's nonce'd chunk scripts load their
 * dependencies) and mirrors the CSP + x-nonce into the request headers —
 * Next.js reads the CSP request header and stamps the nonce onto its own
 * inline/chunk <script> tags automatically.
 *
 * Root layout reads x-nonce from headers(), which opts every page route
 * (including /_not-found) into dynamic rendering: static HTML would carry
 * nonce-less inline scripts that this policy blocks. CSP therefore lives HERE,
 * not in next.config headers() — a static per-request nonce cannot come from
 * build-time config, and a duplicate static CSP header would intersect with
 * this one and break scripts.
 *
 * style-src keeps 'unsafe-inline' (React emits inline style attributes);
 * script-src 'unsafe-inline' is gone — that is the point of this change.
 */
export function proxy(request: NextRequest) {
  const nonce = Buffer.from(crypto.randomUUID()).toString('base64');
  // Dev needs 'unsafe-eval' (React error-overlay stack rewriting); prod never does.
  const isDev = process.env.NODE_ENV === 'development';
  const cspHeader = [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${isDev ? " 'unsafe-eval'" : ''}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    "font-src 'self'",
    "connect-src 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "object-src 'none'",
  ].join('; ');

  const requestHeaders = new Headers(request.headers);
  requestHeaders.set('x-nonce', nonce);
  requestHeaders.set('Content-Security-Policy', cspHeader);

  const response = NextResponse.next({ request: { headers: requestHeaders } });
  response.headers.set('Content-Security-Policy', cspHeader);
  return response;
}

export const config = {
  // Everything that renders HTML. Static assets and the image optimizer never
  // run script; api routes return JSON. Prefetch conditions from the docs
  // matcher are deliberately omitted so RSC prefetch renders also carry the
  // nonce the root layout expects.
  matcher: ['/((?!api|_next/static|_next/image|favicon.ico).*)'],
};
