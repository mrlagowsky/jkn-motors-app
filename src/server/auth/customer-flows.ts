import { randomUUID } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import { parseIdentifier } from "@/lib/identity";
import { recordAudit } from "../audit/log";
import { addMinutes, now } from "../clock";
import { recordConsents, type ConsentChoices } from "../consents/service";
import { db, type DbOrTx } from "../db/client";
import { customerProfiles, users } from "../db/schema";
import { env } from "../env";
import { queueMessage } from "../messaging/outbound";
import { getSettings } from "../settings/service";
import { firstHitAt, hitAll, LIMITS, perIp, takeHit, type Limit } from "./rate-limit";
import { createSession } from "./sessions";
import {
  CODE_MEMORY_HOURS,
  consumeCode,
  consumeLinkToken,
  invalidateSignInTokens,
  issueCode,
  issueLinkToken,
  peekLinkToken,
  revokeTokens,
} from "./tokens";

export type RequestMeta = { ip: string | null; userAgent: string | null };

type CodeSettings = { codeMinutes: number; codeAttempts: number };

/**
 * A challenge handed to an unknown identifier: when it was issued, and its
 * wrong attempts. It answers like a real code (attempts, expiry), so the
 * answers can't tell which phones and e-mails have an account.
 */
const decoyIssued = (challengeId: string, auth: CodeSettings): Limit => ({
  key: `signin:decoy:${challengeId}`,
  max: 1,
  windowSeconds: auth.codeMinutes * 60 + CODE_MEMORY_HOURS * 3600,
});
const decoyAttempts = (challengeId: string, auth: CodeSettings): Limit => ({
  key: `signin:decoy:try:${challengeId}`,
  max: auth.codeAttempts,
  windowSeconds: auth.codeMinutes * 60,
});

/**
 * Step 1 of customer sign-in: e-mail or phone → code (and a magic link by
 * e-mail). The response never reveals whether an account exists: unknown
 * identifiers get a decoy challenge that answers like a real one and never
 * verifies.
 */
export async function requestCustomerSignIn(
  rawIdentifier: string,
  meta: RequestMeta,
): Promise<{ ok: true; challengeId: string; channel: "email" | "sms" } | { ok: false; reason: "invalid_identifier" | "rate_limited" }> {
  const identifier = parseIdentifier(rawIdentifier);
  if (!identifier) return { ok: false, reason: "invalid_identifier" };

  // Per identifier (SMS cost, flooding one person), per address, and a ceiling
  // for everyone together that holds even when addresses rotate.
  const allowed = await hitAll([
    LIMITS.signInRequestPerIdentifier(identifier.value),
    LIMITS.signInRequestPerIdentifierDaily(identifier.value),
    ...perIp(meta.ip, LIMITS.signInRequestPerIp),
    LIMITS.signInRequestAll(),
  ]);
  if (!allowed) return { ok: false, reason: "rate_limited" };

  const auth = await getSettings("auth");
  const channel = identifier.type === "email" ? "email" : "sms";
  const [user] = await db
    .select()
    .from(users)
    .where(
      and(
        identifier.type === "email" ? eq(users.email, identifier.value) : eq(users.phone, identifier.value),
        eq(users.role, "customer"),
        inArray(users.status, ["invited", "active"]),
      ),
    )
    .limit(1);
  if (!user) {
    const decoy = randomUUID();
    await takeHit(decoyIssued(decoy, auth));
    return { ok: true, challengeId: decoy, channel };
  }

  const challengeId = await db.transaction(async (tx) => {
    const code = await issueCode(tx, user.id, auth.codeMinutes);
    let link: string | null = null;
    if (channel === "email") {
      const magic = await issueLinkToken(tx, user.id, "magic_link", auth.codeMinutes);
      link = `${env().APP_URL.replace(/\/$/, "")}/logowanie/link?t=${encodeURIComponent(magic.token)}`;
    }
    await queueMessage(
      {
        userId: user.id,
        channel,
        to: identifier.value,
        templateKey: "sign_in_code",
        vars: { kod: code.code, link },
        inInbox: false,
      },
      tx,
    );
    return code.id;
  });
  return { ok: true, challengeId, channel };
}

export type SignInResult =
  | { ok: true; sessionToken: string; expiresAt: Date; userId: string; needsActivation: boolean }
  | { ok: false; reason: "invalid" | "expired" | "used" | "too_many_attempts" | "rate_limited" };

async function finishCustomerSignIn(userId: string, meta: RequestMeta): Promise<SignInResult> {
  const auth = await getSettings("auth");
  return db.transaction(async (tx) => {
    const [user] = await tx.select().from(users).where(eq(users.id, userId)).limit(1);
    if (!user || user.role !== "customer" || user.status === "deactivated") {
      return { ok: false as const, reason: "invalid" as const };
    }
    await invalidateSignInTokens(tx, userId);
    const session = await createSession(tx, {
      userId,
      days: auth.customerSessionDays,
      mfa: false,
      ip: meta.ip,
      userAgent: meta.userAgent,
    });
    const [profile] = await tx
      .select({ activatedAt: customerProfiles.activatedAt })
      .from(customerProfiles)
      .where(eq(customerProfiles.userId, userId))
      .limit(1);
    // An active account has no use for its invite link: it would stay a second way in.
    if (profile?.activatedAt) await revokeTokens(tx, userId, ["activation"]);
    await recordAudit(tx, { actorId: userId, ip: meta.ip, userAgent: meta.userAgent }, {
      entity: "session",
      entityId: userId,
      action: "sign_in",
    });
    return {
      ok: true as const,
      sessionToken: session.token,
      expiresAt: session.expiresAt,
      userId,
      needsActivation: !profile?.activatedAt,
    };
  });
}

/** Step 2a: the 6-digit code (5 attempts, 10 minutes). */
export async function verifyCustomerCode(challengeId: string, code: string, meta: RequestMeta): Promise<SignInResult> {
  if (!(await hitAll([...perIp(meta.ip, LIMITS.codeAttemptPerIp), LIMITS.codeAttemptAll()]))) {
    return { ok: false, reason: "rate_limited" };
  }
  const auth = await getSettings("auth");
  const result = await consumeCode(challengeId, code.replace(/\s/g, ""), auth.codeAttempts);
  if (!result.ok) return result.reason === "invalid" ? decoyAnswer(challengeId, auth) : result;
  return finishCustomerSignIn(result.token.userId, meta);
}

/** What a real code would answer, for a decoy challenge (unknown identifier); plain "invalid" otherwise. */
async function decoyAnswer(challengeId: string, auth: CodeSettings): Promise<SignInResult> {
  const issuedAt = await firstHitAt(decoyIssued(challengeId, auth));
  if (!issuedAt) return { ok: false, reason: "invalid" };
  const expiredAt = addMinutes(issuedAt, auth.codeMinutes);
  if (expiredAt <= now()) {
    return { ok: false, reason: addMinutes(expiredAt, CODE_MEMORY_HOURS * 60) <= now() ? "invalid" : "expired" };
  }
  const attempt = await takeHit(decoyAttempts(challengeId, auth));
  return { ok: false, reason: !attempt || attempt.remaining === 0 ? "too_many_attempts" : "invalid" };
}

/** Step 2b: the magic link, confirmed with a button press (mail scanners only GET). */
export async function signInWithMagicLink(rawToken: string, meta: RequestMeta): Promise<SignInResult> {
  const consumed = await consumeLinkToken(db, rawToken, "magic_link");
  if (!consumed.ok) return { ok: false, reason: consumed.reason };
  return finishCustomerSignIn(consumed.token.userId, meta);
}

/**
 * Activation page: who is this invite for? Marks the invite as opened. An
 * account that is already active (in-app, or with another link) answers
 * "used": the link never activates twice.
 */
export async function getActivation(rawToken: string) {
  const peek = await peekLinkToken(rawToken, "activation");
  if (!peek.ok) return peek;
  const [user] = await db.select().from(users).where(eq(users.id, peek.token.userId)).limit(1);
  if (!user || user.role !== "customer" || user.status === "deactivated") {
    return { ok: false as const, reason: "invalid" as const };
  }
  if (await isActivated(db, user.id)) return { ok: false as const, reason: "used" as const };
  await db
    .update(customerProfiles)
    .set({ inviteStatus: "opened" })
    .where(and(eq(customerProfiles.userId, user.id), eq(customerProfiles.inviteStatus, "sent")));
  return { ok: true as const, user: { id: user.id, firstName: user.firstName, lastName: user.lastName } };
}

export type ActivationInput = {
  firstName: string;
  lastName: string;
  /** Only the toggles the form showed; the others stay as they are. */
  consents: ConsentChoices;
};

/** The customer confirms their name and consents; the account becomes active and signed in. */
export async function completeActivation(
  rawToken: string,
  input: ActivationInput,
  meta: RequestMeta,
): Promise<SignInResult> {
  const firstName = input.firstName.trim();
  if (!firstName) return { ok: false, reason: "invalid" };
  const userId = await db.transaction(async (tx) => {
    const consumed = await consumeLinkToken(tx, rawToken, "activation");
    if (!consumed.ok) return { error: consumed.reason };
    const id = consumed.token.userId;
    // Already active: the link is burned and nothing is re-run (no consents rewritten).
    if (await isActivated(tx, id, { lock: true })) return { error: "used" as const };
    const ctx = { actorId: id, ip: meta.ip, userAgent: meta.userAgent };
    await tx
      .update(users)
      .set({ firstName, lastName: input.lastName.trim(), status: "active" })
      .where(and(eq(users.id, id), eq(users.role, "customer")));
    await tx
      .update(customerProfiles)
      .set({ inviteStatus: "activated", activatedAt: now() })
      .where(eq(customerProfiles.userId, id));
    // Any other invite link sent to this customer stops working too.
    await revokeTokens(tx, id, ["activation"]);
    await recordConsents(tx, id, input.consents, { method: "app" }, ctx);
    await recordAudit(tx, ctx, { entity: "customer", entityId: id, action: "activate" });
    return { id };
  });
  if ("error" in userId) return { ok: false, reason: userId.error ?? "invalid" };
  return finishCustomerSignIn(userId.id, meta);
}

/**
 * A customer who signed in with a code before using their invite link
 * finishes activation in-app (same consents step, no token needed).
 */
export async function completeActivationSignedIn(userId: string, input: ActivationInput, meta: RequestMeta) {
  await db.transaction(async (tx) => {
    const ctx = { actorId: userId, ip: meta.ip, userAgent: meta.userAgent };
    await tx
      .update(users)
      .set({ firstName: input.firstName.trim(), lastName: input.lastName.trim(), status: "active" })
      .where(and(eq(users.id, userId), eq(users.role, "customer")));
    await tx
      .update(customerProfiles)
      .set({ inviteStatus: "activated", activatedAt: now() })
      .where(eq(customerProfiles.userId, userId));
    // The invite link would otherwise stay a way in (and re-run activation) until it expires.
    await revokeTokens(tx, userId, ["activation"]);
    await recordConsents(tx, userId, input.consents, { method: "app" }, ctx);
    await recordAudit(tx, ctx, { entity: "customer", entityId: userId, action: "activate" });
  });
}

async function isActivated(conn: DbOrTx, userId: string, opts: { lock?: boolean } = {}) {
  const query = conn
    .select({ activatedAt: customerProfiles.activatedAt })
    .from(customerProfiles)
    .where(eq(customerProfiles.userId, userId))
    .limit(1);
  const [profile] = opts.lock ? await query.for("update") : await query;
  return !!profile?.activatedAt;
}
