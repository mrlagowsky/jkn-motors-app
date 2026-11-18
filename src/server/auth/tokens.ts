import { and, eq, gt, inArray, isNull, lt, or } from "drizzle-orm";
import { addMinutes, now } from "../clock";
import { db, type DbOrTx } from "../db/client";
import { authTokens } from "../db/schema";
import { hashToken, randomCode, randomToken, safeEqual } from "./crypto";

export type TokenPurpose = (typeof authTokens.$inferSelect)["purpose"];

/** Issue a long random token (links). Returns the raw token: send it, never store it. */
export async function issueLinkToken(
  conn: DbOrTx,
  userId: string,
  purpose: Exclude<TokenPurpose, "otp">,
  ttlMinutes: number,
  createdBy: string | null = null,
) {
  const token = randomToken();
  const [row] = await conn
    .insert(authTokens)
    .values({
      userId,
      purpose,
      tokenHash: hashToken(token),
      expiresAt: addMinutes(now(), ttlMinutes),
      createdBy,
    })
    .returning({ id: authTokens.id });
  return { id: row.id, token };
}

/** Issue a 6-digit code. The code is bound to the row id (kept in a cookie). */
export async function issueCode(conn: DbOrTx, userId: string, ttlMinutes: number) {
  const code = randomCode();
  const [row] = await conn
    .insert(authTokens)
    .values({ userId, purpose: "otp", tokenHash: "pending", expiresAt: addMinutes(now(), ttlMinutes) })
    .returning({ id: authTokens.id });
  await conn
    .update(authTokens)
    .set({ tokenHash: hashToken(`${row.id}:${code}`) })
    .where(eq(authTokens.id, row.id));
  return { id: row.id, code };
}

export type ConsumeResult<T> =
  | { ok: true; token: T }
  | { ok: false; reason: "invalid" | "expired" | "used" | "too_many_attempts" };

/** Look up a link token without consuming it (e.g. to render the activation form). */
export async function peekLinkToken(rawToken: string, purpose: TokenPurpose) {
  const [row] = await db
    .select()
    .from(authTokens)
    .where(and(eq(authTokens.tokenHash, hashToken(rawToken)), eq(authTokens.purpose, purpose)))
    .limit(1);
  if (!row) return { ok: false as const, reason: "invalid" as const };
  if (row.usedAt) return { ok: false as const, reason: "used" as const };
  if (row.expiresAt <= now()) return { ok: false as const, reason: "expired" as const };
  return { ok: true as const, token: row };
}

/** Atomically mark a link token used. Only one caller can win. */
export async function consumeLinkToken(conn: DbOrTx, rawToken: string, purpose: TokenPurpose) {
  const [row] = await conn
    .update(authTokens)
    .set({ usedAt: now() })
    .where(
      and(
        eq(authTokens.tokenHash, hashToken(rawToken)),
        eq(authTokens.purpose, purpose),
        isNull(authTokens.usedAt),
        gt(authTokens.expiresAt, now()),
      ),
    )
    .returning();
  if (row) return { ok: true as const, token: row };
  const peek = await peekLinkToken(rawToken, purpose);
  return { ok: false as const, reason: peek.ok ? ("invalid" as const) : peek.reason };
}

/**
 * How long a sign-in code still answers "expired" after it expired; later it
 * is just "invalid". Decoy challenges for unknown identifiers answer the same
 * way (customer-flows.ts), so old challenges don't reveal accounts either.
 */
export const CODE_MEMORY_HOURS = 24;

/** Check a 6-digit code against its row. Counts the attempt; consumes on success. */
export async function consumeCode(
  tokenId: string,
  code: string,
  maxAttempts: number,
): Promise<ConsumeResult<typeof authTokens.$inferSelect>> {
  if (!/^[0-9a-f-]{36}$/i.test(tokenId)) return { ok: false, reason: "invalid" };
  return db.transaction(async (tx) => {
    const [row] = await tx
      .select()
      .from(authTokens)
      .where(and(eq(authTokens.id, tokenId), eq(authTokens.purpose, "otp")))
      .for("update")
      .limit(1);
    if (!row) return { ok: false, reason: "invalid" };
    if (row.usedAt) return { ok: false, reason: "used" };
    if (row.expiresAt <= now()) {
      return { ok: false, reason: addMinutes(row.expiresAt, CODE_MEMORY_HOURS * 60) <= now() ? "invalid" : "expired" };
    }
    if (row.attempts >= maxAttempts) return { ok: false, reason: "too_many_attempts" };
    const attempts = row.attempts + 1;
    const match = safeEqual(row.tokenHash, hashToken(`${row.id}:${code.trim()}`));
    await tx
      .update(authTokens)
      .set(match ? { attempts, usedAt: now() } : { attempts })
      .where(eq(authTokens.id, row.id));
    if (match) return { ok: true, token: row };
    return { ok: false, reason: attempts >= maxAttempts ? "too_many_attempts" : "invalid" };
  });
}

/** After a successful sign-in, burn every other outstanding sign-in token for the user. */
export async function invalidateSignInTokens(conn: DbOrTx, userId: string) {
  await conn
    .update(authTokens)
    .set({ usedAt: now() })
    .where(
      and(
        eq(authTokens.userId, userId),
        inArray(authTokens.purpose, ["otp", "magic_link", "mfa_pending"]),
        isNull(authTokens.usedAt),
      ),
    );
}

/** Revoke pending tokens of given purposes (e.g. resend invite, deactivate). */
export async function revokeTokens(conn: DbOrTx, userId: string, purposes: TokenPurpose[]) {
  await conn
    .update(authTokens)
    .set({ usedAt: now() })
    .where(and(eq(authTokens.userId, userId), inArray(authTokens.purpose, purposes), isNull(authTokens.usedAt)));
}

export async function purgeExpiredTokens(olderThanDays = 30) {
  const cutoff = new Date(now().getTime() - olderThanDays * 86_400_000);
  await db.delete(authTokens).where(or(lt(authTokens.expiresAt, cutoff), lt(authTokens.usedAt, cutoff)));
}
