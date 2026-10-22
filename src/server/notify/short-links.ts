import { and, eq, gt, isNull, sql } from "drizzle-orm";
import { hashToken, randomToken } from "../auth/crypto";
import { addDays, now } from "../clock";
import { db, type DbOrTx } from "../db/client";
import { shortLinks, type ShortLinkScope } from "../db/schema";
import { env } from "../env";
import { getSettings } from "../settings/service";

/**
 * Short links on the app's own domain keep SMS short and count clicks
 * (spec §6). Tokens are 128 bits; only their HMAC is stored. A signed-out
 * visitor gets a read-only view of that one item (no costs, no other cars).
 */
export async function createShortLink(
  conn: DbOrTx,
  input: { customerId: string; target: string; scope: ShortLinkScope; createdBy?: string | null; campaignId?: string | null; validDays?: number },
) {
  const links = await getSettings("links", conn);
  const token = randomToken(16);
  // Opt-out links must keep working as long as the message may be read.
  const days = input.validDays ?? (input.scope.type === "optout" ? 3650 : input.campaignId ? Math.max(links.readOnlyLinkDays, 120) : links.readOnlyLinkDays);
  await conn.insert(shortLinks).values({
    tokenHash: hashToken(`short:${token}`),
    target: input.target,
    customerId: input.customerId,
    scope: input.scope,
    expiresAt: addDays(now(), days),
    campaignId: input.campaignId ?? null,
    createdBy: input.createdBy ?? null,
  });
  return { token, url: `${env().APP_URL.replace(/\/$/, "")}/s/${token}` };
}

/** Resolve without counting a click (form posts from the link's page). */
export async function findShortLink(token: string) {
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(token)) return null;
  const [row] = await db
    .select()
    .from(shortLinks)
    .where(and(eq(shortLinks.tokenHash, hashToken(`short:${token}`)), isNull(shortLinks.revokedAt), gt(shortLinks.expiresAt, now())))
    .limit(1);
  return row ?? null;
}

/** Resolve and count a click. Expired or revoked links resolve to null. */
export async function openShortLink(token: string) {
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(token)) return null;
  const [row] = await db
    .update(shortLinks)
    .set({ clicks: sql`${shortLinks.clicks} + 1` })
    .where(and(eq(shortLinks.tokenHash, hashToken(`short:${token}`)), isNull(shortLinks.revokedAt), gt(shortLinks.expiresAt, now())))
    .returning();
  return row ?? null;
}
