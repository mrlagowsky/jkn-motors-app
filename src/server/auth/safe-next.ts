import type { Route } from "next";

const MAX_LENGTH = 512;
const BASE = "http://next.invalid";

/**
 * Only allow same-site relative redirects after sign-in (no open redirects).
 * URL parsers drop tabs and newlines and read "\" as "/", so "/<TAB>/evil.example"
 * would become "//evil.example": anything unusual is refused, then the value is
 * parsed and must stay on this origin. Returns the normalised path.
 */
export function safeNext(next: string | null | undefined, fallback: string): Route {
  if (!next || next.length > MAX_LENGTH) return fallback as Route;
  if (!next.startsWith("/") || next.startsWith("//") || next.includes("\\")) return fallback as Route;
  // C0 control characters (tab, CR, LF…) and DEL.
  if (/[\u0000-\u001f\u007f]/.test(next)) return fallback as Route;
  let url: URL;
  try {
    url = new URL(next, BASE);
  } catch {
    return fallback as Route;
  }
  // "/x/..//evil" resolves to the path "//evil", which a browser reads as another host.
  if (url.origin !== BASE || url.pathname.startsWith("//")) return fallback as Route;
  return `${url.pathname}${url.search}${url.hash}` as Route;
}
