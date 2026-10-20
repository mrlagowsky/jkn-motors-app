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
  input: { customerId: string; target: string; scope: ShortLinkScope; createdBy?: string | null },
) {
  const links = await getSettings("links", conn);
  const token = randomToken(16);
  await conn.insert(shortLinks).values({
    tokenHash: hashToken(`short:${token}`),
    target: input.target,
    customerId: input.customerId,
    scope: input.scope,
    expiresAt: addDays(now(), links.readOnlyLinkDays),
    createdBy: input.createdBy ?? null,
  });
  return { token, url: `${env().APP_URL.replace(/\/$/, "")}/s/${token}` };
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
