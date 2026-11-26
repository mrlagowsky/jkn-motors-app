/**
 * Decisions taken by src/proxy.ts before a page renders. Plain functions, so
 * unit tests can check them without a server.
 */
import { isWorkshopView } from "@/lib/capabilities";

/** Customer screens: every folder of src/app/(customer), plus /witaj. A unit test keeps this complete. */
export const CUSTOMER_PREFIXES = ["/garaz", "/terminy", "/wiadomosci", "/konto", "/umow", "/witaj", "/wydarzenia", "/kampania"];

/** Staff screens: every folder of src/app/(staff). A unit test keeps this complete. */
export const STAFF_PREFIXES = [
  "/szukaj",
  "/warsztat",
  "/terminarz",
  "/do-kontaktu",
  "/wiecej",
  "/profil",
  "/admin",
  "/nowy-klient",
  "/klienci",
  "/pojazdy",
  "/wizyty",
  "/szybkie-zdjecie",
  "/zadania",
  "/przyjecie",
];

/**
 * Request header with the path being opened (set by the proxy on every page
 * request), so a stale or revoked session sent to sign-in comes back here.
 */
export const PATH_HEADER = "x-jkn-path";

/**
 * Home screen after sign-in (spec §13, owner feedback 26.11.2026): customers → Garaż,
 * the simple workshop view → Zadania, admins and the office → Szukaj.
 */
export function homePathFor(user: { role: string; capabilities: readonly string[] }): "/garaz" | "/zadania" | "/szukaj" {
  if (user.role === "customer") return "/garaz";
  return isWorkshopView(user) ? "/zadania" : "/szukaj";
}

export function matchesPrefix(pathname: string, prefixes: readonly string[]) {
  return prefixes.some((p) => pathname === p || pathname.startsWith(`${p}/`));
}

/** The sign-in page for a protected path, or null for public paths. */
export function signInPageFor(pathname: string): "/logowanie" | "/zespol/logowanie" | null {
  if (matchesPrefix(pathname, STAFF_PREFIXES)) return "/zespol/logowanie";
  if (matchesPrefix(pathname, CUSTOMER_PREFIXES)) return "/logowanie";
  return null;
}

/** This computer itself: browsers treat it as a secure context even over http. */
function isLocalHost(hostname: string) {
  return (
    hostname === "localhost" ||
    hostname.endsWith(".localhost") ||
    hostname === "[::1]" ||
    /^127(?:\.\d{1,3}){3}$/.test(hostname)
  );
}

/**
 * Where to send a plain-http page request when the app's public address is
 * https, e.g. a phone on the workshop Wi-Fi opening http://<server-ip>:3000.
 * Browsers drop the Secure session cookies over http, so sign-in would loop
 * back to the form without a word; the public address works. Null when the
 * request is fine as it is: already https (directly or per the proxy in
 * front), this computer itself, or the public host already (a TLS proxy that
 * doesn't say "https" would otherwise be redirected forever).
 */
export function httpsRedirectTarget(input: { appUrl: string | undefined; https: boolean; host: string | null; path: string }): string | null {
  if (input.https || !input.appUrl || !input.host) return null;
  let app: URL;
  let hostname: string;
  try {
    app = new URL(input.appUrl);
    hostname = new URL(`http://${input.host}`).hostname.toLowerCase();
  } catch {
    return null;
  }
  if (app.protocol !== "https:" || isLocalHost(hostname) || hostname === app.hostname.toLowerCase()) return null;
  return `${app.origin}${input.path.startsWith("/") ? input.path : "/"}`;
}
