import { and, count, eq, gt, inArray, lt, min, sql } from "drizzle-orm";
import type { Actor } from "../authz/actor";
import { now } from "../clock";
import { db } from "../db/client";
import { rateLimitHits } from "../db/schema";
import { DomainError } from "../errors";
import { ipRateKey } from "./client-ip";
import { hashToken } from "./crypto";

export type Limit = { key: string; max: number; windowSeconds: number };

/** A counted hit; it can be given back, so a limit can count only failures or only what went through. */
export type Hit = { id: string; remaining: number };

const storedKey = (key: string) => hashToken(`rl:${key}`);

/**
 * Sliding-window limiter backed by PostgreSQL, so it holds across server
 * instances. Records the hit and returns it, or null when the limit is used up.
 * Keys that contain personal data are hashed before storage.
 */
export async function takeHit(limit: Limit): Promise<Hit | null> {
  const key = storedKey(limit.key);
  const since = new Date(now().getTime() - limit.windowSeconds * 1000);
  return db.transaction(async (tx) => {
    // Serialise concurrent hits on the same key so count-then-insert is exact.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${key}, 0))`);
    const [{ n }] = await tx
      .select({ n: count() })
      .from(rateLimitHits)
      .where(and(eq(rateLimitHits.key, key), gt(rateLimitHits.at, since)));
    if (n >= limit.max) return null;
    const [row] = await tx.insert(rateLimitHits).values({ key, at: now() }).returning({ id: rateLimitHits.id });
    return { id: row.id, remaining: limit.max - n - 1 };
  });
}

/** Give counted hits back. */
export async function releaseHits(hits: (Hit | null)[]) {
  const ids = hits.filter((h): h is Hit => h !== null).map((h) => h.id);
  if (ids.length) await db.delete(rateLimitHits).where(inArray(rateLimitHits.id, ids));
}

/** Records the hit and returns whether it is within the limit. */
export async function hit(limit: Limit): Promise<boolean> {
  return (await takeHit(limit)) !== null;
}

/** All limits must pass; every one is counted. */
export async function hitAll(limits: Limit[]): Promise<boolean> {
  const results = await Promise.all(limits.map(hit));
  return results.every(Boolean);
}

/** When a key was first counted within its window (null: never). */
export async function firstHitAt(limit: Pick<Limit, "key" | "windowSeconds">): Promise<Date | null> {
  const since = new Date(now().getTime() - limit.windowSeconds * 1000);
  const [row] = await db
    .select({ at: min(rateLimitHits.at) })
    .from(rateLimitHits)
    .where(and(eq(rateLimitHits.key, storedKey(limit.key)), gt(rateLimitHits.at, since)));
  return row?.at ?? null;
}

export async function purgeRateLimitHits(olderThanHours = 48) {
  const cutoff = new Date(now().getTime() - olderThanHours * 3_600_000);
  await db.delete(rateLimitHits).where(lt(rateLimitHits.at, cutoff));
}

/** The per-address limit, when the address is known (TRUSTED_PROXY "none" knows none). */
export function perIp(ip: string | null, limit: (ip: string) => Limit): Limit[] {
  return ip ? [limit(ip)] : [];
}

/** "mileage": a customer's own mileage updates (they move reminder timing and can trigger a message). */
export type CustomerAction = "booking" | "reschedule" | "request" | "question" | "mileage";

const MINUTES_15 = 15 * 60;
const DAY = 24 * 3600;

/**
 * Per-address limits key IPv6 by /64. The "all" ceilings don't depend on the
 * address at all: they hold even when addresses rotate or are unknown.
 */
export const LIMITS = {
  signInRequestPerIdentifier: (id: string): Limit => ({ key: `signin:id:${id}`, max: 5, windowSeconds: MINUTES_15 }),
  /** Caps the sign-in codes (SMS cost) one phone or e-mail can be sent in a day. */
  signInRequestPerIdentifierDaily: (id: string): Limit => ({ key: `signin:id:day:${id}`, max: 20, windowSeconds: DAY }),
  signInRequestPerIp: (ip: string): Limit => ({ key: `signin:ip:${ipRateKey(ip)}`, max: 30, windowSeconds: MINUTES_15 }),
  signInRequestAll: (): Limit => ({ key: "signin:all", max: 300, windowSeconds: MINUTES_15 }),
  codeAttemptPerIp: (ip: string): Limit => ({ key: `code:ip:${ipRateKey(ip)}`, max: 30, windowSeconds: MINUTES_15 }),
  codeAttemptAll: (): Limit => ({ key: "code:all", max: 300, windowSeconds: MINUTES_15 }),
  staffPasswordPerEmail: (email: string): Limit => ({ key: `staff:pw:${email}`, max: 10, windowSeconds: MINUTES_15 }),
  staffPasswordPerIp: (ip: string): Limit => ({ key: `staff:pw:ip:${ipRateKey(ip)}`, max: 50, windowSeconds: MINUTES_15 }),
  staffPasswordAll: (): Limit => ({ key: "staff:pw:all", max: 200, windowSeconds: MINUTES_15 }),
  /** Wrong step-up codes per employee, whatever the address (a lost, signed-in phone). */
  stepUpFailuresPerUser: (userId: string): Limit => ({ key: `stepup:user:${userId}`, max: 5, windowSeconds: MINUTES_15 }),
  inviteAcceptPerIp: (ip: string): Limit => ({ key: `invite:ip:${ipRateKey(ip)}`, max: 10, windowSeconds: MINUTES_15 }),
  inviteAcceptAll: (): Limit => ({ key: "invite:all", max: 100, windowSeconds: MINUTES_15 }),
  customerActionBurst: (action: CustomerAction, userId: string): Limit => ({ key: `cust:${action}:burst:${userId}`, max: 5, windowSeconds: 10 * 60 }),
  customerActionDaily: (action: CustomerAction, userId: string): Limit => ({ key: `cust:${action}:day:${userId}`, max: 20, windowSeconds: DAY }),
  /** Writes through one mileage-question link without signing in (mileage or "Nie pytaj mnie więcej"). */
  mileageLinkDaily: (linkId: string): Limit => ({ key: `mileage:link:${linkId}`, max: 10, windowSeconds: DAY }),
};

/**
 * Caps per customer on actions that create work for staff or send messages
 * (bookings, reschedules, requests, questions): a script or a taken-over
 * account can't fill every free slot, flood "Do kontaktu" or reschedule in a
 * loop with an SMS each time. Only actions that went through are counted.
 */
export async function limitCustomerAction<T>(actor: Actor, action: CustomerAction, run: () => Promise<T>): Promise<T> {
  const taken: Hit[] = [];
  for (const limit of [LIMITS.customerActionBurst(action, actor.user.id), LIMITS.customerActionDaily(action, actor.user.id)]) {
    const h = await takeHit(limit);
    if (!h) {
      await releaseHits(taken);
      throw new DomainError("rate_limited");
    }
    taken.push(h);
  }
  try {
    return await run();
  } catch (err) {
    await releaseHits(taken);
    throw err;
  }
}
