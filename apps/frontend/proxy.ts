import { NextRequest, NextResponse } from 'next/server';

/**
 * Content Security Policy for every page.
 *
 * The crypt key that opens all of a user's data sits in localStorage, so a
 * script injected into the page (XSS) could read it. The policy makes
 * injected scripts not run: only scripts carrying this response's random
 * nonce (Next.js adds it to its own) and what they load ('strict-dynamic')
 * may execute. 'wasm-unsafe-eval' lets libsodium compile its WebAssembly.
 *
 * connect-src allows the backend (from the same runtime variables as
 * app/api/config/route.ts) and any https: URL, because ICS calendar feeds
 * are fetched straight from the browser. No upgrade-insecure-requests:
 * self-hosted installs may run on plain http.
 */
export function buildContentSecurityPolicy(options: {
  nonce: string;
  isDev: boolean;
  backendHttpUrl: string;
  backendWsUrl: string;
}): string {
  const { nonce, isDev, backendHttpUrl, backendWsUrl } = options;
  const connectSources = new Set(["'self'", 'https:', originOf(backendHttpUrl), originOf(backendWsUrl)]);
  connectSources.delete('');

  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic' 'wasm-unsafe-eval'${isDev ? " 'unsafe-eval'" : ''}`,
    // Component libraries set inline style attributes; styles can't run code.
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' blob: data:",
    "font-src 'self' data:",
    `connect-src ${[...connectSources].join(' ')}`,
    "worker-src 'self'",
    "manifest-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; ');
}

function originOf(url: string): string {
  try {
    return new URL(url).origin.replace(/^null$/, '');
  } catch {
    return '';
  }
}

export function proxy(request: NextRequest) {
  const nonce = Buffer.from(crypto.randomUUID()).toString('base64');
  const { hostname, host, protocol, origin } = request.nextUrl;
  const isLocal = hostname === 'localhost' || hostname === '127.0.0.1';
  const policy = buildContentSecurityPolicy({
    nonce,
    isDev: process.env.NODE_ENV === 'development',
    // Same fallbacks as app/api/config/route.ts.
    backendHttpUrl: process.env.PUBLIC_BACKEND_HTTP_URL ?? (isLocal ? 'http://localhost:3001' : origin),
    backendWsUrl:
      process.env.PUBLIC_BACKEND_WS_URL ??
      (isLocal ? 'ws://localhost:3001' : `${protocol === 'https:' ? 'wss:' : 'ws:'}//${host}`),
  });

  const requestHeaders = new Headers(request.headers);
  requestHeaders.set('x-nonce', nonce);
  requestHeaders.set('Content-Security-Policy', policy);

  const response = NextResponse.next({ request: { headers: requestHeaders } });
  response.headers.set('Content-Security-Policy', policy);
  response.headers.set('X-Content-Type-Options', 'nosniff');
  response.headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  return response;
}

export const config = {
  matcher: [
    {
      source: '/((?!api|_next/static|_next/image|favicon.ico|icon|sw.js|locales).*)',
      missing: [
        { type: 'header', key: 'next-router-prefetch' },
        { type: 'header', key: 'purpose', value: 'prefetch' },
      ],
    },
  ],
};
