import type { Actor } from "../authz/actor";
import { env } from "../env";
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
  const session = await validateSessionToken(decodeURIComponent(token));
  if (!session) return null;
  return {
    user: session.user,
    sessionId: session.id,
    mfaAt: session.mfaAt,
    ip: req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || null,
    userAgent: req.headers.get("user-agent"),
  };
}

/** Same-origin check for state-changing requests (defence in depth on top of SameSite cookies). */
export function isSameOrigin(req: Request): boolean {
  const origin = req.headers.get("origin");
  if (!origin) return req.headers.get("sec-fetch-site") !== "cross-site";
  const allowed = new Set([new URL(env().APP_URL).origin, new URL(req.url).origin]);
  return allowed.has(origin);
}
