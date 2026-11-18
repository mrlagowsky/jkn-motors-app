import { and, asc, eq, inArray, isNull, ne } from "drizzle-orm";
import { normalizeEmail, toE164 } from "@/lib/identity";
import { recordAudit, SYSTEM, type AuditContext } from "../audit/log";
import { checkPasswordPolicy, hashPassword, verifyPassword } from "../auth/password";
import { hit } from "../auth/rate-limit";
import { revokeAllSessions } from "../auth/sessions";
import { issueLinkToken, revokeTokens } from "../auth/tokens";
import { assertAdmin, assertRecentMfa, assertStaff, auditContext, type Actor } from "../authz/actor";
import { DEFAULT_EMPLOYEE_CAPABILITIES, normalizeCapabilities } from "../authz/capabilities";
import { addMinutes, now } from "../clock";
import { db, type DbOrTx, type Tx } from "../db/client";
import { sessions, users } from "../db/schema";
import { env } from "../env";
import { DomainError, validationError, type FieldIssue } from "../errors";
import { channelLive } from "../messaging/channels";
import { queueMessage } from "../messaging/outbound";
import { getSettings } from "../settings/service";

export type StaffRole = "employee" | "admin";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Invites made on the server console (admin:create, admin:reset) are valid 7 days. */
const CONSOLE_INVITE_MINUTES = 7 * 24 * 60;

export async function listStaff(actor: Actor) {
  assertAdmin(actor);
  return db
    .select({
      id: users.id,
      firstName: users.firstName,
      lastName: users.lastName,
      email: users.email,
      phone: users.phone,
      role: users.role,
      status: users.status,
      capabilities: users.capabilities,
      totpEnabledAt: users.totpEnabledAt,
      lastLoginAt: users.lastLoginAt,
    })
    .from(users)
    .where(inArray(users.role, ["employee", "admin"]))
    .orderBy(asc(users.status), asc(users.firstName));
}

export async function getStaffMember(actor: Actor, id: string) {
  assertAdmin(actor);
  // A mistyped or truncated link is "not found", not a database error.
  if (!UUID.test(id)) throw new DomainError("not_found");
  const [row] = await db
    .select()
    .from(users)
    .where(and(eq(users.id, id), inArray(users.role, ["employee", "admin"])))
    .limit(1);
  if (!row) throw new DomainError("not_found");
  const { passwordHash: _p, totpSecretEnc: _t, ...safe } = row;
  return { ...safe, hasPassword: !!row.passwordHash };
}

async function stepUp(actor: Actor) {
  const auth = await getSettings("auth");
  assertRecentMfa(actor, auth.stepUpMinutes);
}

/**
 * Phone and e-mail identify one account across staff and customers alike
 * (unique indexes on users), so an employee can't reuse the number of a
 * customer account. Say so on the field instead of failing at the index.
 */
async function assertContactFree(conn: DbOrTx, contact: { email?: string | null; phone?: string | null }, exceptUserId?: string) {
  const issues: FieldIssue[] = [];
  const others = exceptUserId ? ne(users.id, exceptUserId) : undefined;
  if (contact.email) {
    const [dupe] = await conn.select({ id: users.id }).from(users).where(and(eq(users.email, contact.email), others)).limit(1);
    if (dupe) issues.push({ field: "email", code: "staff_email_taken" });
  }
  if (contact.phone) {
    const [dupe] = await conn.select({ id: users.id }).from(users).where(and(eq(users.phone, contact.phone), others)).limit(1);
    if (dupe) issues.push({ field: "phone", code: "staff_phone_taken" });
  }
  if (issues.length) throw validationError(issues);
}

/** Two saves at once can still meet at the unique index: the same field error. */
function contactConflict(err: unknown): DomainError | null {
  // Drizzle wraps the driver error; PostgreSQL's code and constraint are on `cause`.
  const pg = ((err as { cause?: unknown } | null)?.cause ?? err) as { code?: string; constraint?: string } | null;
  if (pg?.code !== "23505") return null;
  if (pg.constraint === "users_email_key") return validationError([{ field: "email", code: "staff_email_taken" }]);
  if (pg.constraint === "users_phone_key") return validationError([{ field: "phone", code: "staff_phone_taken" }]);
  return null;
}

/** A fresh staff invite. The raw link goes to the admin's screen or the console, never into a URL or the database. */
export type StaffInviteLink = {
  userId: string;
  name: string;
  email: string;
  url: string;
  expiresAt: Date;
  /** The e-mail with the link was queued too; false when e-mail isn't configured (channelLive). */
  emailSent: boolean;
};

/** The link in a staff invite: /zespol/zaproszenie sets the password, then 2FA. */
export function staffInviteUrl(token: string) {
  return `${env().APP_URL.replace(/\/$/, "")}/zespol/zaproszenie?t=${encodeURIComponent(token)}`;
}

/**
 * Issue a staff invite; earlier links stop working. The e-mail is queued only
 * when e-mail really goes out, so an install without a provider records
 * nothing as "sent" and the admin hands the link over instead.
 */
async function issueStaffInviteTx(
  tx: Tx,
  userId: string,
  opts: { actorId: string | null; ttlMinutes?: number; email?: boolean },
): Promise<StaffInviteLink> {
  const [user] = await tx.select().from(users).where(eq(users.id, userId)).limit(1);
  if (!user?.email) throw new DomainError("invalid_state");
  const ttlMinutes = opts.ttlMinutes ?? (await getSettings("links", tx)).activationDays * 24 * 60;
  await revokeTokens(tx, userId, ["staff_invite"]);
  const { token } = await issueLinkToken(tx, userId, "staff_invite", ttlMinutes, opts.actorId);
  const url = staffInviteUrl(token);
  let emailSent = false;
  if (opts.email !== false && channelLive("email")) {
    const messageId = await queueMessage(
      {
        userId,
        channel: "email",
        to: user.email,
        templateKey: "staff_invite",
        vars: { imię: user.firstName, link: url },
        senderType: opts.actorId ? "employee" : "system",
        senderId: opts.actorId,
        inInbox: false,
      },
      tx,
    );
    // null would mean a switched-off template; staff_invite is a secret one and can't be.
    emailSent = messageId != null;
  }
  return {
    userId,
    name: `${user.firstName} ${user.lastName}`.trim(),
    email: user.email,
    url,
    expiresAt: addMinutes(now(), ttlMinutes),
    emailSent,
  };
}

/** The admin saw a link that grants access: who and when goes to the audit log (never the link). */
async function recordLinkShown(tx: Tx, ctx: AuditContext, invite: StaffInviteLink) {
  await recordAudit(tx, ctx, {
    entity: "employee",
    entityId: invite.userId,
    action: "invite_link_shown",
    after: { emailSent: invite.emailSent, expiresAt: invite.expiresAt },
  });
}

export type InviteEmployeeInput = {
  firstName: string;
  lastName: string;
  email: string;
  phone?: string | null;
  role: StaffRole;
  capabilities: string[];
};

/**
 * Admin adds an employee (spec §9). The invite link comes back to the admin,
 * shown once on screen (copy, QR code), and is e-mailed when e-mail is live.
 */
export async function inviteEmployee(actor: Actor, input: InviteEmployeeInput) {
  assertAdmin(actor);
  await stepUp(actor); // assigning a role is a sensitive action
  const issues: FieldIssue[] = [];
  const firstName = input.firstName.trim();
  if (!firstName) issues.push({ field: "firstName", code: "required" });
  const email = normalizeEmail(input.email);
  if (!email) issues.push({ field: "email", code: "invalid_email" });
  const phone = input.phone?.trim() ? toE164(input.phone) : null;
  if (input.phone?.trim() && !phone) issues.push({ field: "phone", code: "invalid_phone" });
  if (issues.length) throw validationError(issues);
  await assertContactFree(db, { email, phone });

  try {
    return await db.transaction(async (tx) => {
      const [user] = await tx
        .insert(users)
        .values({
          role: input.role,
          status: "invited",
          firstName,
          lastName: input.lastName.trim(),
          email,
          phone,
          capabilities: input.role === "admin" ? [] : normalizeCapabilities(input.capabilities),
          createdBy: actor.user.id,
        })
        .returning({ id: users.id });
      await recordAudit(tx, auditContext(actor), {
        entity: "employee",
        entityId: user.id,
        action: "invite",
        after: { firstName, lastName: input.lastName, email, role: input.role, capabilities: input.capabilities },
      });
      const invite = await issueStaffInviteTx(tx, user.id, { actorId: actor.user.id });
      await recordLinkShown(tx, auditContext(actor), invite);
      return { userId: user.id, invite };
    });
  } catch (err) {
    throw contactConflict(err) ?? err;
  }
}

/**
 * A new link for someone who hasn't set a password yet; the old link stops
 * working. The admin sees the link, so this asks for a fresh 2FA like every
 * action that hands out access. Active accounts: resetStaffAccess.
 */
export async function resendStaffInvite(actor: Actor, userId: string) {
  assertAdmin(actor);
  await stepUp(actor);
  const member = await getStaffMember(actor, userId);
  if (member.status !== "invited" || member.hasPassword) throw new DomainError("invalid_state");
  return db.transaction(async (tx) => {
    const invite = await issueStaffInviteTx(tx, userId, { actorId: actor.user.id });
    await recordAudit(tx, auditContext(actor), {
      entity: "employee",
      entityId: userId,
      action: "invite_resent",
      after: { emailSent: invite.emailSent },
    });
    await recordLinkShown(tx, auditContext(actor), invite);
    return invite;
  });
}

/**
 * "Reset dostępu" for a forgotten password or a lost phone (spec §14): signs
 * the employee out everywhere, the current password and 2FA stop working at
 * once, and a fresh invite link lets them set both anew (acceptStaffInvite).
 * Not for yourself: Profil → Zmień hasło, or `npm run admin:reset`.
 */
export async function resetStaffAccess(actor: Actor, userId: string) {
  assertAdmin(actor);
  await stepUp(actor);
  const member = await getStaffMember(actor, userId);
  if (member.id === actor.user.id || member.status === "deactivated") throw new DomainError("invalid_state");
  return db.transaction(async (tx) => {
    const invite = await resetAccessTx(tx, userId, auditContext(actor), { actorId: actor.user.id });
    await recordLinkShown(tx, auditContext(actor), invite);
    return invite;
  });
}

/** Old credentials out, a fresh invite in: shared by Zespół and the console. */
async function resetAccessTx(
  tx: Tx,
  userId: string,
  ctx: AuditContext,
  opts: { actorId: string | null; ttlMinutes?: number; email?: boolean; via?: "cli" },
) {
  const [before] = await tx.select().from(users).where(eq(users.id, userId)).for("update").limit(1);
  if (!before) throw new DomainError("not_found");
  // Only the console reaches a deactivated account: it comes back like reactivateEmployee.
  const status = before.status === "deactivated" ? (before.passwordHash ? "active" : "invited") : before.status;
  await tx
    .update(users)
    .set({ passwordHash: null, totpSecretEnc: null, totpEnabledAt: null, totpLastStep: null, status, deactivatedAt: null })
    .where(eq(users.id, userId));
  await revokeAllSessions(tx, userId);
  await revokeTokens(tx, userId, ["staff_invite", "mfa_pending"]);
  const invite = await issueStaffInviteTx(tx, userId, opts);
  await recordAudit(tx, ctx, {
    entity: "employee",
    entityId: userId,
    action: "access_reset",
    before: { status: before.status, hadPassword: !!before.passwordHash, had2fa: !!before.totpEnabledAt },
    after: { status, emailSent: invite.emailSent, ...(opts.via ? { via: opts.via } : {}) },
  });
  return invite;
}

/**
 * Console recovery (`npm run admin:reset`) when nobody can help in Zespół:
 * the only admin forgot the password, lost the phone or the admin:create
 * link. Also restores a deactivated account. Nobody is signed in, so the
 * audit entry is a system one; the link is printed on the server's own screen
 * (not e-mailed) and valid 7 days.
 */
export async function recoverStaffAccess(rawEmail: string) {
  const email = normalizeEmail(rawEmail);
  if (!email) throw validationError([{ field: "email", code: "invalid_email" }]);
  return db.transaction(async (tx) => {
    const [user] = await tx
      .select({ id: users.id, role: users.role, status: users.status })
      .from(users)
      .where(and(eq(users.email, email), inArray(users.role, ["employee", "admin"])))
      .limit(1);
    if (!user) throw new DomainError("not_found");
    const invite = await resetAccessTx(tx, user.id, SYSTEM, {
      actorId: null,
      ttlMinutes: CONSOLE_INVITE_MINUTES,
      email: false,
      via: "cli",
    });
    return { ...invite, role: user.role as StaffRole, reactivated: user.status === "deactivated" };
  });
}

/**
 * Console bootstrap (`npm run admin:create`): the first admin on a fresh
 * database, before anyone can sign in to invite them. The link is returned
 * to print and e-mailed when e-mail is live. An existing e-mail is refused
 * (details.role says whose): recover a staff account with admin:reset.
 */
export async function bootstrapStaff(input: { email: string; firstName: string; lastName?: string; role: StaffRole }) {
  const email = normalizeEmail(input.email);
  const firstName = input.firstName.trim();
  const issues: FieldIssue[] = [];
  if (!email) issues.push({ field: "email", code: "invalid_email" });
  if (!firstName) issues.push({ field: "firstName", code: "required" });
  if (issues.length || !email) throw validationError(issues);
  const [existing] = await db.select({ id: users.id, role: users.role }).from(users).where(eq(users.email, email)).limit(1);
  if (existing) throw new DomainError("duplicate_email", { userId: existing.id, role: existing.role });

  return db.transaction(async (tx) => {
    const [user] = await tx
      .insert(users)
      .values({
        role: input.role,
        status: "invited",
        firstName,
        lastName: input.lastName?.trim() ?? "",
        email,
        capabilities: input.role === "admin" ? [] : DEFAULT_EMPLOYEE_CAPABILITIES,
      })
      .returning({ id: users.id });
    const invite = await issueStaffInviteTx(tx, user.id, { actorId: null, ttlMinutes: CONSOLE_INVITE_MINUTES });
    await recordAudit(tx, SYSTEM, {
      entity: "employee",
      entityId: user.id,
      action: input.role === "admin" ? "bootstrap_admin" : "bootstrap_employee",
      after: { email, firstName, role: input.role, emailSent: invite.emailSent },
    });
    return invite;
  });
}

/** Count active admins other than `exceptId`. */
async function otherActiveAdmins(tx: Tx, exceptId: string) {
  const rows = await tx
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.role, "admin"), eq(users.status, "active"), ne(users.id, exceptId)))
    .for("update");
  return rows.length;
}

export type UpdateEmployeeInput = {
  firstName: string;
  lastName: string;
  phone?: string | null;
  role: StaffRole;
  capabilities: string[];
};

export async function updateEmployee(actor: Actor, userId: string, input: UpdateEmployeeInput) {
  assertAdmin(actor);
  const before = await getStaffMember(actor, userId);
  const roleChanged = before.role !== input.role;
  if (roleChanged) await stepUp(actor);
  const phone = input.phone?.trim() ? toE164(input.phone) : null;
  if (input.phone?.trim() && !phone) {
    throw new DomainError("validation", { issues: [{ field: "phone", code: "invalid_phone" }] });
  }
  if (!input.firstName.trim()) {
    throw new DomainError("validation", { issues: [{ field: "firstName", code: "required" }] });
  }
  if (phone && phone !== before.phone) await assertContactFree(db, { phone }, userId);

  try {
    await db.transaction(async (tx) => {
      // The last active admin cannot be demoted (spec §2).
      if (roleChanged && before.role === "admin" && before.status === "active" && (await otherActiveAdmins(tx, userId)) === 0) {
        throw new DomainError("last_admin");
      }
      const after = {
        firstName: input.firstName.trim(),
        lastName: input.lastName.trim(),
        phone,
        role: input.role,
        capabilities: input.role === "admin" ? [] : normalizeCapabilities(input.capabilities),
      };
      await tx.update(users).set(after).where(eq(users.id, userId));
      await recordAudit(tx, auditContext(actor), {
        entity: "employee",
        entityId: userId,
        action: roleChanged ? "role_change" : "update",
        before: {
          firstName: before.firstName,
          lastName: before.lastName,
          phone: before.phone,
          role: before.role,
          capabilities: before.capabilities,
        },
        after,
      });
      // A changed role or capability set applies on the next request; sessions
      // are re-read every request, so nothing else is needed.
    });
  } catch (err) {
    throw contactConflict(err) ?? err;
  }
}

/**
 * Deactivate: sessions are revoked at once; the name stays on records they
 * wrote. Staff who authored records are never hard-deleted (spec §2).
 */
export async function deactivateEmployee(actor: Actor, userId: string) {
  assertAdmin(actor);
  const member = await getStaffMember(actor, userId);
  if (member.status === "deactivated") return;
  await db.transaction(async (tx) => {
    if (member.role === "admin" && member.status === "active" && (await otherActiveAdmins(tx, userId)) === 0) {
      throw new DomainError("last_admin");
    }
    await tx.update(users).set({ status: "deactivated", deactivatedAt: now() }).where(eq(users.id, userId));
    await revokeAllSessions(tx, userId);
    await revokeTokens(tx, userId, ["staff_invite", "mfa_pending"]);
    await recordAudit(tx, auditContext(actor), {
      entity: "employee",
      entityId: userId,
      action: "deactivate",
      before: { status: member.status },
      after: { status: "deactivated" },
    });
  });
}

export async function reactivateEmployee(actor: Actor, userId: string) {
  assertAdmin(actor);
  const member = await getStaffMember(actor, userId);
  if (member.status !== "deactivated") return;
  const status = member.hasPassword ? "active" : "invited";
  await db.transaction(async (tx) => {
    await tx.update(users).set({ status, deactivatedAt: null }).where(eq(users.id, userId));
    await recordAudit(tx, auditContext(actor), {
      entity: "employee",
      entityId: userId,
      action: "reactivate",
      before: { status: "deactivated" },
      after: { status },
    });
  });
}

/** Lost phone: revoke every session and reset 2FA in one step (spec §14). */
export async function resetEmployee2fa(actor: Actor, userId: string) {
  assertAdmin(actor);
  await stepUp(actor);
  await getStaffMember(actor, userId);
  await db.transaction(async (tx) => {
    await tx
      .update(users)
      .set({ totpSecretEnc: null, totpEnabledAt: null, totpLastStep: null })
      .where(eq(users.id, userId));
    await revokeAllSessions(tx, userId);
    await revokeTokens(tx, userId, ["mfa_pending"]);
    await recordAudit(tx, auditContext(actor), { entity: "employee", entityId: userId, action: "reset_2fa" });
  });
}

export async function revokeEmployeeSessions(actor: Actor, userId: string) {
  assertAdmin(actor);
  await getStaffMember(actor, userId);
  await db.transaction(async (tx) => {
    await revokeAllSessions(tx, userId);
    await recordAudit(tx, auditContext(actor), { entity: "employee", entityId: userId, action: "revoke_sessions" });
  });
}

export type ChangePasswordInput = { current: string; password: string; confirm: string };

/**
 * Profil → Zmień hasło (spec §9). The current password first, then the same
 * policy as when accepting an invite (12+ characters, not in known breaches).
 * Every other device signs in again; this one stays signed in.
 */
export async function changeOwnPassword(actor: Actor, input: ChangePasswordInput) {
  assertStaff(actor);
  const allowed = await hit({ key: `staff:pw-change:${actor.user.id}`, max: 5, windowSeconds: 15 * 60 });
  if (!allowed) throw new DomainError("rate_limited");
  const [me] = await db.select({ passwordHash: users.passwordHash }).from(users).where(eq(users.id, actor.user.id)).limit(1);
  if (!me?.passwordHash || !(await verifyPassword(me.passwordHash, input.current))) {
    await recordAudit(db, auditContext(actor), { entity: "employee", entityId: actor.user.id, action: "password_change_failed" });
    throw validationError([{ field: "current", code: "wrong_password" }]);
  }
  if (input.password !== input.confirm) throw validationError([{ field: "confirm", code: "password_mismatch" }]);
  const problem = await checkPasswordPolicy(input.password);
  if (problem) throw validationError([{ field: "password", code: `password_${problem}` }]);
  if (await verifyPassword(me.passwordHash, input.password)) {
    throw validationError([{ field: "password", code: "password_unchanged" }]);
  }

  const passwordHash = await hashPassword(input.password);
  await db.transaction(async (tx) => {
    await tx.update(users).set({ passwordHash }).where(eq(users.id, actor.user.id));
    await tx
      .update(sessions)
      .set({ revokedAt: now() })
      .where(and(eq(sessions.userId, actor.user.id), isNull(sessions.revokedAt), ne(sessions.id, actor.sessionId)));
    // A pending invite link would set a password too.
    await revokeTokens(tx, actor.user.id, ["staff_invite", "mfa_pending"]);
    await recordAudit(tx, auditContext(actor), { entity: "employee", entityId: actor.user.id, action: "password_changed" });
  });
}
