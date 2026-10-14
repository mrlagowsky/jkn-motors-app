import { and, count, eq, gt, lt, sql } from "drizzle-orm";
import { now } from "../clock";
import { db } from "../db/client";
import { rateLimitHits } from "../db/schema";
import { hashToken } from "./crypto";

export type Limit = { key: string; max: number; windowSeconds: number };

/**
 * Sliding-window limiter backed by PostgreSQL, so it holds across server
 * instances. Records the hit and returns whether it is within the limit.
 * Keys that contain personal data are hashed before storage.
 */
export async function hit(limit: Limit): Promise<boolean> {
  const key = hashToken(`rl:${limit.key}`);
  const since = new Date(now().getTime() - limit.windowSeconds * 1000);
  return db.transaction(async (tx) => {
    // Serialise concurrent hits on the same key so count-then-insert is exact.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${key}, 0))`);
    const [{ n }] = await tx
      .select({ n: count() })
      .from(rateLimitHits)
      .where(and(eq(rateLimitHits.key, key), gt(rateLimitHits.at, since)));
    if (n >= limit.max) return false;
    await tx.insert(rateLimitHits).values({ key, at: now() });
    return true;
  });
}

/** All limits must pass; every one is counted. */
export async function hitAll(limits: Limit[]): Promise<boolean> {
  const results = await Promise.all(limits.map(hit));
  return results.every(Boolean);
}

export async function purgeRateLimitHits(olderThanHours = 48) {
  const cutoff = new Date(now().getTime() - olderThanHours * 3_600_000);
  await db.delete(rateLimitHits).where(lt(rateLimitHits.at, cutoff));
}

export const LIMITS = {
  signInRequestPerIdentifier: (id: string): Limit => ({ key: `signin:id:${id}`, max: 5, windowSeconds: 15 * 60 }),
  signInRequestPerIp: (ip: string): Limit => ({ key: `signin:ip:${ip}`, max: 30, windowSeconds: 15 * 60 }),
  codeAttemptPerIp: (ip: string): Limit => ({ key: `code:ip:${ip}`, max: 30, windowSeconds: 15 * 60 }),
  staffPasswordPerEmail: (email: string): Limit => ({ key: `staff:pw:${email}`, max: 10, windowSeconds: 15 * 60 }),
  staffPasswordPerIp: (ip: string): Limit => ({ key: `staff:pw:ip:${ip}`, max: 50, windowSeconds: 15 * 60 }),
};
