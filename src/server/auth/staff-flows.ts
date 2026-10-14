import { and, eq, inArray } from "drizzle-orm";
import { normalizeEmail } from "@/lib/identity";
import { recordAudit } from "../audit/log";
import { db } from "../db/client";
import { authTokens, users } from "../db/schema";
import { getSettings } from "../settings/service";
import type { RequestMeta } from "./customer-flows";
import { burnPasswordCheck, checkPasswordPolicy, hashPassword, verifyPassword, type PasswordProblem } from "./password";
import { hitAll, LIMITS } from "./rate-limit";
import { createSession, markSessionMfa } from "./sessions";
import { consumeLinkToken, invalidateSignInTokens, issueLinkToken, peekLinkToken, revokeTokens } from "./tokens";
import { newTotpSecret, totpUri, verifyTotp } from "./totp";
import { decryptSecret } from "./crypto";
import { now } from "../clock";

const PENDING_MINUTES = 10;
const PENDING_ATTEMPTS = 5;

export type PasswordStepResult =
  | { ok: true; pendingToken: string; next: "verify" | "enroll" }
  | { ok: false; reason: "invalid" | "rate_limited" };

/** Staff step 1: e-mail + password. Never reveals which part was wrong. */
export async function staffPasswordStep(rawEmail: string, password: string, meta: RequestMeta): Promise<PasswordStepResult> {
  const email = normalizeEmail(rawEmail) ?? rawEmail.trim().toLowerCase();
  const allowed = await hitAll([LIMITS.staffPasswordPerEmail(email), LIMITS.staffPasswordPerIp(meta.ip ?? "unknown")]);
  if (!allowed) return { ok: false, reason: "rate_limited" };

  const [user] = await db
    .select()
    .from(users)
    .where(and(eq(users.email, email), inArray(users.role, ["employee", "admin"]), eq(users.status, "active")))
    .limit(1);
  if (!user?.passwordHash) {
    await burnPasswordCheck(password);
    return { ok: false, reason: "invalid" };
  }
  if (!(await verifyPassword(user.passwordHash, password))) {
    await recordAudit(db, { actorId: user.id, ...meta }, { entity: "session", entityId: user.id, action: "password_failed" });
    return { ok: false, reason: "invalid" };
  }
  const { token } = await issueLinkToken(db, user.id, "mfa_pending", PENDING_MINUTES);
  return { ok: true, pendingToken: token, next: user.totpEnabledAt ? "verify" : "enroll" };
}

/** Resolve a pending second-factor token without consuming it. */
async function pendingUser(pendingToken: string) {
  const peek = await peekLinkToken(pendingToken, "mfa_pending");
  if (!peek.ok) return null;
  if (peek.token.attempts >= PENDING_ATTEMPTS) return null;
  const [user] = await db.select().from(users).where(eq(users.id, peek.token.userId)).limit(1);
  if (!user || user.role === "customer" || user.status === "deactivated") return null;
  return { user, tokenId: peek.token.id };
}

async function countAttempt(tokenId: string) {
  const [row] = await db.select({ attempts: authTokens.attempts }).from(authTokens).where(eq(authTokens.id, tokenId));
  await db.update(authTokens).set({ attempts: (row?.attempts ?? 0) + 1 }).where(eq(authTokens.id, tokenId));
}

export type MfaResult =
  | { ok: true; sessionToken: string; expiresAt: Date }
  | { ok: false; reason: "invalid_code" | "expired" };

async function finishStaffSignIn(userId: string, pendingToken: string, meta: RequestMeta): Promise<MfaResult> {
  const auth = await getSettings("auth");
  return db.transaction(async (tx) => {
    const consumed = await consumeLinkToken(tx, pendingToken, "mfa_pending");
    if (!consumed.ok) return { ok: false as const, reason: "expired" as const };
    await invalidateSignInTokens(tx, userId);
    const session = await createSession(tx, {
      userId,
      days: auth.staffSessionDays,
      mfa: true,
      ip: meta.ip,
      userAgent: meta.userAgent,
    });
    await recordAudit(tx, { actorId: userId, ...meta }, { entity: "session", entityId: userId, action: "sign_in" });
    return { ok: true as const, sessionToken: session.token, expiresAt: session.expiresAt };
  });
}

/** Staff step 2: TOTP code from the authenticator app. */
export async function staffVerifyTotp(pendingToken: string, code: string, meta: RequestMeta): Promise<MfaResult> {
  const pending = await pendingUser(pendingToken);
  if (!pending?.user.totpSecretEnc || !pending.user.totpEnabledAt) return { ok: false, reason: "expired" };
  const step = await verifyTotp(pending.user.totpSecretEnc, code, pending.user.totpLastStep);
  if (step == null) {
    await countAttempt(pending.tokenId);
    return { ok: false, reason: "invalid_code" };
  }
  await db.update(users).set({ totpLastStep: step }).where(eq(users.id, pending.user.id));
  return finishStaffSignIn(pending.user.id, pendingToken, meta);
}

/** Enrollment: create (or reuse) an un-confirmed secret and return what the QR code needs. */
export async function staffEnrollStart(pendingToken: string) {
  const pending = await pendingUser(pendingToken);
  if (!pending || pending.user.totpEnabledAt) return null;
  let sealed = pending.user.totpSecretEnc;
  let secret: string;
  if (sealed) {
    secret = decryptSecret(sealed);
  } else {
    ({ secret, sealed } = newTotpSecret());
    await db.update(users).set({ totpSecretEnc: sealed }).where(eq(users.id, pending.user.id));
  }
  return { secret, uri: totpUri(secret, pending.user.email ?? pending.user.firstName) };
}

/** Enrollment: the first valid code turns 2FA on and signs the employee in. */
export async function staffEnrollFinish(pendingToken: string, code: string, meta: RequestMeta): Promise<MfaResult> {
  const pending = await pendingUser(pendingToken);
  if (!pending?.user.totpSecretEnc || pending.user.totpEnabledAt) return { ok: false, reason: "expired" };
  const step = await verifyTotp(pending.user.totpSecretEnc, code, null);
  if (step == null) {
    await countAttempt(pending.tokenId);
    return { ok: false, reason: "invalid_code" };
  }
  await db.transaction(async (tx) => {
    await tx
      .update(users)
      .set({ totpEnabledAt: now(), totpLastStep: step, status: "active" })
      .where(eq(users.id, pending.user.id));
    await recordAudit(tx, { actorId: pending.user.id, ...meta }, { entity: "employee", entityId: pending.user.id, action: "2fa_enabled" });
  });
  return finishStaffSignIn(pending.user.id, pendingToken, meta);
}

/** Invite page: who is this for? */
export async function getStaffInvite(rawToken: string) {
  const peek = await peekLinkToken(rawToken, "staff_invite");
  if (!peek.ok) return peek;
  const [user] = await db.select().from(users).where(eq(users.id, peek.token.userId)).limit(1);
  if (!user || user.role === "customer" || user.status === "deactivated") return { ok: false as const, reason: "invalid" as const };
  return { ok: true as const, user: { firstName: user.firstName, email: user.email } };
}

export type AcceptInviteResult =
  | { ok: true; pendingToken: string }
  | { ok: false; reason: PasswordProblem | "mismatch" | "invalid" | "expired" | "used" | "too_many_attempts" };

/** The employee sets a password; next comes mandatory 2FA enrollment. */
export async function acceptStaffInvite(rawToken: string, password: string, confirm: string, meta: RequestMeta): Promise<AcceptInviteResult> {
  if (password !== confirm) return { ok: false, reason: "mismatch" };
  const problem = await checkPasswordPolicy(password);
  if (problem) return { ok: false, reason: problem };
  const passwordHash = await hashPassword(password);
  return db.transaction(async (tx) => {
    const consumed = await consumeLinkToken(tx, rawToken, "staff_invite");
    if (!consumed.ok) return { ok: false as const, reason: consumed.reason };
    const userId = consumed.token.userId;
    // A fresh invite always starts 2FA from scratch.
    await tx
      .update(users)
      .set({ passwordHash, totpSecretEnc: null, totpEnabledAt: null, totpLastStep: null, status: "active" })
      .where(eq(users.id, userId));
    await revokeTokens(tx, userId, ["mfa_pending"]);
    await recordAudit(tx, { actorId: userId, ...meta }, { entity: "employee", entityId: userId, action: "password_set" });
    const { token } = await issueLinkToken(tx, userId, "mfa_pending", PENDING_MINUTES);
    return { ok: true as const, pendingToken: token };
  });
}

/** Step-up: re-enter a TOTP code before a sensitive action (spec §2). */
export async function staffStepUp(sessionId: string, userId: string, code: string, meta: RequestMeta) {
  const allowed = await hitAll([LIMITS.staffPasswordPerIp(meta.ip ?? "unknown")]);
  if (!allowed) return false;
  const [user] = await db.select().from(users).where(eq(users.id, userId)).limit(1);
  if (!user?.totpSecretEnc || !user.totpEnabledAt) return false;
  const step = await verifyTotp(user.totpSecretEnc, code, user.totpLastStep);
  if (step == null) return false;
  await db.update(users).set({ totpLastStep: step }).where(eq(users.id, userId));
  await markSessionMfa(sessionId);
  await recordAudit(db, { actorId: userId, ...meta }, { entity: "session", entityId: sessionId, action: "step_up" });
  return true;
}
