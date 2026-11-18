import { and, eq, gt, isNull, lt, or } from "drizzle-orm";
import { addDays, now } from "../clock";
import { db, type DbOrTx } from "../db/client";
import { sessions, users } from "../db/schema";
import { hashToken, randomToken } from "./crypto";

export const SESSION_COOKIE = "jkn_session";

export type SessionUser = {
  id: string;
  role: "customer" | "employee" | "admin";
  status: "invited" | "active" | "deactivated";
  firstName: string;
  lastName: string;
  email: string | null;
  phone: string | null;
  photoUrl: string | null;
  capabilities: string[];
};

export type ValidSession = {
  id: string;
  userId: string;
  expiresAt: Date;
  mfaAt: Date | null;
  user: SessionUser;
};

export async function createSession(
  conn: DbOrTx,
  input: { userId: string; days: number; mfa: boolean; ip?: string | null; userAgent?: string | null },
) {
  const token = randomToken();
  const expiresAt = addDays(now(), input.days);
  await conn.insert(sessions).values({
    tokenHash: hashToken(token),
    userId: input.userId,
    expiresAt,
    mfaAt: input.mfa ? now() : null,
    lastSeenAt: now(),
    ip: input.ip ?? null,
    userAgent: input.userAgent?.slice(0, 300) ?? null,
    createdBy: input.userId,
  });
  await conn.update(users).set({ lastLoginAt: now() }).where(eq(users.id, input.userId));
  return { token, expiresAt };
}

const TOUCH_INTERVAL_MS = 5 * 60_000;

/**
 * Resolve a session token. Deactivated users, revoked and expired sessions
 * resolve to null, so revocation takes effect on the very next request.
 */
export async function validateSessionToken(token: string): Promise<ValidSession | null> {
  if (!token || token.length > 100) return null;
  const [row] = await db
    .select({
      id: sessions.id,
      userId: sessions.userId,
      expiresAt: sessions.expiresAt,
      mfaAt: sessions.mfaAt,
      lastSeenAt: sessions.lastSeenAt,
      user: {
        id: users.id,
        role: users.role,
        status: users.status,
        firstName: users.firstName,
        lastName: users.lastName,
        email: users.email,
        phone: users.phone,
        photoUrl: users.photoUrl,
        capabilities: users.capabilities,
      },
    })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(
      and(eq(sessions.tokenHash, hashToken(token)), isNull(sessions.revokedAt), gt(sessions.expiresAt, now())),
    )
    .limit(1);
  if (!row || row.user.status === "deactivated") return null;
  // Staff sessions are only valid after the second factor.
  if (row.user.role !== "customer" && !row.mfaAt) return null;

  if (now().getTime() - row.lastSeenAt.getTime() > TOUCH_INTERVAL_MS) {
    await db.update(sessions).set({ lastSeenAt: now() }).where(eq(sessions.id, row.id));
  }
  const { lastSeenAt: _lastSeenAt, ...session } = row;
  return session;
}

export async function revokeSession(sessionId: string, conn: DbOrTx = db) {
  await conn.update(sessions).set({ revokedAt: now() }).where(eq(sessions.id, sessionId));
}

export async function revokeSessionByToken(token: string) {
  await db
    .update(sessions)
    .set({ revokedAt: now() })
    .where(and(eq(sessions.tokenHash, hashToken(token)), isNull(sessions.revokedAt)));
}

/** "Sessions are revoked at once" (spec §2): deactivation, lost phone, 2FA reset. */
export async function revokeAllSessions(conn: DbOrTx, userId: string) {
  await conn
    .update(sessions)
    .set({ revokedAt: now() })
    .where(and(eq(sessions.userId, userId), isNull(sessions.revokedAt)));
}

export async function markSessionMfa(sessionId: string, conn: DbOrTx = db) {
  await conn.update(sessions).set({ mfaAt: now() }).where(eq(sessions.id, sessionId));
}

export async function purgeOldSessions(olderThanDays = 30) {
  const cutoff = new Date(now().getTime() - olderThanDays * 86_400_000);
  await db.delete(sessions).where(or(lt(sessions.expiresAt, cutoff), lt(sessions.revokedAt, cutoff)));
}
