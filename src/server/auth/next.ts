import "server-only";
import type { Route } from "next";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { cache } from "react";
import type { Actor } from "../authz/actor";
import { hasCapability, type Capability } from "../authz/capabilities";
import { env } from "../env";
import { clientIp } from "./client-ip";
import type { RequestMeta } from "./customer-flows";
import { homePathFor, PATH_HEADER } from "./proxy-rules";
import { safeNext } from "./safe-next";
import { SESSION_COOKIE, validateSessionToken, type ValidSession } from "./sessions";

export { safeNext };

/** Short-lived cookies for multi-step sign-in. */
export const CHALLENGE_COOKIE = "jkn_challenge";
export const MFA_COOKIE = "jkn_mfa";
/** Non-httpOnly flag read once by the client to play the sign-in curtain. */
export const CURTAIN_COOKIE = "jkn_curtain";

/**
 * Cookies are Secure whenever the public address is https. Plain-http
 * requests from other machines are redirected to that address first
 * (src/proxy.ts), so the cookies always arrive over https or on localhost.
 */
function secure() {
  return env().APP_URL.startsWith("https://");
}

export async function getRequestMeta(): Promise<RequestMeta> {
  const h = await headers();
  return { ip: clientIp(h), userAgent: h.get("user-agent")?.slice(0, 300) ?? null };
}

/** The current session, read once per request. */
export const getSession = cache(async (): Promise<ValidSession | null> => {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  if (!token) return null;
  return validateSessionToken(token);
});

export const getActor = cache(async (): Promise<Actor | null> => {
  const session = await getSession();
  if (!session) return null;
  const meta = await getRequestMeta();
  return { user: session.user, sessionId: session.id, mfaAt: session.mfaAt, ...meta };
});

/**
 * Home screen: customers → Garaż; the simple workshop view → Zadania
 * (owner feedback 26.11.2026); admins and the office → Szukaj. Given only a
 * role (no capabilities), staff go to /szukaj, whose page sends the workshop view on.
 */
export function homeFor(user: Pick<Actor["user"], "role" | "capabilities"> | Actor["user"]["role"]): "/garaz" | "/zadania" | "/szukaj" {
  if (typeof user === "string") return user === "customer" ? "/garaz" : "/szukaj";
  return homePathFor(user);
}

/** Sign-in, then back to the page being opened (expired or revoked sessions too, not only a missing cookie). */
async function toSignIn(page: "/logowanie" | "/zespol/logowanie"): Promise<never> {
  const back = safeNext((await headers()).get(PATH_HEADER), "");
  redirect(dynamicRoute(back && back !== "/" ? `${page}?next=${encodeURIComponent(back)}` : page));
}

/** Customer-only screens. Staff are sent to their own home; anonymous visitors to sign-in. */
export async function requireCustomer(): Promise<Actor> {
  const actor = await getActor();
  if (!actor) return toSignIn("/logowanie");
  if (actor.user.role !== "customer") redirect(homeFor(actor.user));
  return actor;
}

export async function requireStaff(): Promise<Actor> {
  const actor = await getActor();
  if (!actor) return toSignIn("/zespol/logowanie");
  if (actor.user.role === "customer") redirect("/garaz");
  return actor;
}

export async function requireAdmin(): Promise<Actor> {
  const actor = await requireStaff();
  if (actor.user.role !== "admin") redirect(homeFor(actor.user));
  return actor;
}

/** Staff with a capability; everyone else goes to their own home screen. */
export async function requireCapability(cap: Capability): Promise<Actor> {
  const actor = await requireStaff();
  if (!hasCapability(actor.user, cap)) redirect(homeFor(actor.user));
  return actor;
}

/** Office-only screens (customer data, Do kontaktu, Terminarz…): the workshop view goes to /zadania. */
export function requireOfficeView(): Promise<Actor> {
  return requireCapability("customers.view");
}

export async function setSessionCookie(token: string, expiresAt: Date) {
  (await cookies()).set(SESSION_COOKIE, token, {
    httpOnly: true,
    secure: secure(),
    sameSite: "lax",
    path: "/",
    expires: expiresAt,
  });
  (await cookies()).set(CURTAIN_COOKIE, "1", { secure: secure(), sameSite: "lax", path: "/", maxAge: 60 });
}

export async function clearSessionCookie() {
  (await cookies()).delete(SESSION_COOKIE);
}

export async function setFlowCookie(name: typeof CHALLENGE_COOKIE | typeof MFA_COOKIE, value: string, minutes: number) {
  (await cookies()).set(name, value, {
    httpOnly: true,
    secure: secure(),
    sameSite: "lax",
    path: "/",
    maxAge: minutes * 60,
  });
}

export async function readFlowCookie(name: typeof CHALLENGE_COOKIE | typeof MFA_COOKIE) {
  return (await cookies()).get(name)?.value ?? null;
}

export async function clearFlowCookie(name: typeof CHALLENGE_COOKIE | typeof MFA_COOKIE) {
  (await cookies()).delete(name);
}

/** A path built at runtime (query strings, ids) for redirect(); typed routes can't see it. */
export const dynamicRoute = (path: string) => path as Route;
