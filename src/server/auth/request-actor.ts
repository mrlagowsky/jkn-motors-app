import type { Actor } from "../authz/actor";
import { env } from "../env";
import { clientIp } from "./client-ip";
import { SESSION_COOKIE, validateSessionToken } from "./sessions";

/**
 * Resolve the signed-in person from a raw Request (route handlers and
 * libraries like tus that don't run inside Next's request context).
 */
export async function actorFromRequest(req: Request): Promise<Actor | null> {
  const cookie = req.headers.get("cookie") ?? "";
  const token = cookie
    .split(";")
    .map((c) => c.trim())
    .find((c) => c.startsWith(`${SESSION_COOKIE}=`))
    ?.slice(SESSION_COOKIE.length + 1);
  if (!token) return null;
  let decoded: string;
  try {
    decoded = decodeURIComponent(token);
  } catch {
    return null;
  }
  const session = await validateSessionToken(decoded);
  if (!session) return null;
  return {
    user: session.user,
    sessionId: session.id,
    mfaAt: session.mfaAt,
    ip: clientIp(req.headers),
    userAgent: req.headers.get("user-agent")?.slice(0, 300) ?? null,
  };
}

/** Same-origin check for state-changing requests (defence in depth on top of SameSite cookies). */
export function isSameOrigin(req: Request): boolean {
  const origin = req.headers.get("origin");
  if (!origin) return req.headers.get("sec-fetch-site") !== "cross-site";
  const allowed = new Set([new URL(env().APP_URL).origin, new URL(req.url).origin]);
  if (allowed.has(origin)) return true;
  // The host the browser actually opened, as Next's own server-action check
  // compares it: req.url names the address the server listens on instead.
  const host = (req.headers.get("x-forwarded-host") ?? req.headers.get("host"))?.split(",")[0]?.trim();
  try {
    return !!host && new URL(origin).host === host;
  } catch {
    return false;
  }
}
