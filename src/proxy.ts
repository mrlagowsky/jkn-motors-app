import { NextResponse, type NextRequest } from "next/server";

/**
 * Runs before every page request:
 * 1. Strict, nonce-based Content Security Policy plus security headers (spec §14).
 * 2. Optimistic redirect to sign-in when there is no session cookie at all.
 *    This is only a fast path: every page and action still checks the session
 *    on the server (src/server/auth/next.ts).
 */
const SESSION_COOKIE = "jkn_session";

const CUSTOMER_PREFIXES = ["/garaz", "/terminy", "/wiadomosci", "/konto", "/umow", "/witaj", "/wydarzenia", "/kampania"];
const STAFF_PREFIXES = [
  "/szukaj",
  "/warsztat",
  "/do-kontaktu",
  "/wiecej",
  "/profil",
  "/admin",
  "/nowy-klient",
  "/klienci",
  "/pojazdy",
  "/wizyty",
  "/szybkie-zdjecie",
];

function matches(pathname: string, prefixes: string[]) {
  return prefixes.some((p) => pathname === p || pathname.startsWith(`${p}/`));
}

function contentSecurityPolicy(nonce: string, isDev: boolean, https: boolean) {
  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${isDev ? " 'unsafe-eval'" : ""}`,
    // Inline style attributes (React style props) need this; styles can't run code.
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' blob: data:",
    "media-src 'self' blob:",
    "font-src 'self'",
    // NHTSA vPIC is called from the browser for VIN decoding (spec §12).
    `connect-src 'self' https://vpic.nhtsa.dot.gov${isDev ? " ws:" : ""}`,
    "worker-src 'self'",
    "manifest-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    // Over plain http (a demo on the local network) this would send every request to https and break the page.
    ...(https ? ["upgrade-insecure-requests"] : []),
  ].join("; ");
}

export function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  const hasSession = request.cookies.has(SESSION_COOKIE);

  if (!hasSession && (matches(pathname, CUSTOMER_PREFIXES) || matches(pathname, STAFF_PREFIXES))) {
    const signIn = matches(pathname, STAFF_PREFIXES) ? "/zespol/logowanie" : "/logowanie";
    const url = new URL(signIn, request.url);
    url.searchParams.set("next", `${pathname}${search}`);
    return NextResponse.redirect(url);
  }

  const isDev = process.env.NODE_ENV === "development";
  // Production runs behind TLS (directly or at a proxy that says so); HTTPS-only headers go out only then.
  const https = request.nextUrl.protocol === "https:" || request.headers.get("x-forwarded-proto") === "https";
  const nonce = Buffer.from(crypto.randomUUID()).toString("base64");
  const csp = contentSecurityPolicy(nonce, isDev, https);

  const requestHeaders = new Headers(request.headers);
  requestHeaders.set("x-nonce", nonce);
  requestHeaders.set("Content-Security-Policy", csp);

  const response = NextResponse.next({ request: { headers: requestHeaders } });
  response.headers.set("Content-Security-Policy", csp);
  response.headers.set("X-Content-Type-Options", "nosniff");
  response.headers.set("X-Frame-Options", "DENY");
  response.headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
  response.headers.set("Permissions-Policy", "camera=(self), microphone=(self), geolocation=(), payment=()");
  response.headers.set("Cross-Origin-Opener-Policy", "same-origin");
  if (!isDev && https) response.headers.set("Strict-Transport-Security", "max-age=63072000; includeSubDomains; preload");
  return response;
}

export const config = {
  matcher: [
    {
      // Pages only: skip static assets, images, the service worker and prefetches.
      source: "/((?!api|_next/static|_next/image|favicon.ico|sw.js|manifest.webmanifest|icons|brand|fonts).*)",
      missing: [
        { type: "header", key: "next-router-prefetch" },
        { type: "header", key: "purpose", value: "prefetch" },
      ],
    },
  ],
};
