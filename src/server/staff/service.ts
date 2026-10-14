import { and, asc, eq, inArray, ne } from "drizzle-orm";
import { normalizeEmail, toE164 } from "@/lib/identity";
import { recordAudit } from "../audit/log";
import { revokeAllSessions } from "../auth/sessions";
import { issueLinkToken, revokeTokens } from "../auth/tokens";
import { assertAdmin, assertRecentMfa, auditContext, type Actor } from "../authz/actor";
import { normalizeCapabilities } from "../authz/capabilities";
import { now } from "../clock";
import { db, type Tx } from "../db/client";
import { users } from "../db/schema";
import { env } from "../env";
import { DomainError } from "../errors";
import { queueMessage } from "../messaging/outbound";
import { getSettings } from "../settings/service";

export type StaffRole = "employee" | "admin";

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

export type InviteEmployeeInput = {
  firstName: string;
  lastName: string;
  email: string;
  phone?: string | null;
  role: StaffRole;
  capabilities: string[];
};

/** Admin adds an employee; they get an email to set a password and 2FA (spec §9). */
export async function inviteEmployee(actor: Actor, input: InviteEmployeeInput) {
  assertAdmin(actor);
  await stepUp(actor); // assigning a role is a sensitive action
  const issues: { field: string; code: string }[] = [];
  const firstName = input.firstName.trim();
  if (!firstName) issues.push({ field: "firstName", code: "required" });
  const email = normalizeEmail(input.email);
  if (!email) issues.push({ field: "email", code: "invalid_email" });
  const phone = input.phone?.trim() ? toE164(input.phone) : null;
  if (input.phone?.trim() && !phone) issues.push({ field: "phone", code: "invalid_phone" });
  if (issues.length) throw new DomainError("validation", { issues });

  const [dupe] = await db.select({ id: users.id }).from(users).where(eq(users.email, email!)).limit(1);
  if (dupe) throw new DomainError("duplicate_email", { userId: dupe.id });
  if (phone) {
    const [p] = await db.select({ id: users.id }).from(users).where(eq(users.phone, phone)).limit(1);
    if (p) throw new DomainError("duplicate_phone", { userId: p.id });
  }

  return db.transaction(async (tx) => {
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
    await sendStaffInviteTx(tx, user.id, actor.user.id);
    return { userId: user.id };
  });
}

async function sendStaffInviteTx(tx: Tx, userId: string, actorId: string | null) {
  const [user] = await tx.select().from(users).where(eq(users.id, userId)).limit(1);
  if (!user?.email) throw new DomainError("invalid_state");
  const links = await getSettings("links", tx);
  await revokeTokens(tx, userId, ["staff_invite"]);
  const { token } = await issueLinkToken(tx, userId, "staff_invite", links.activationDays * 24 * 60, actorId);
  const link = `${env().APP_URL.replace(/\/$/, "")}/zespol/zaproszenie?t=${encodeURIComponent(token)}`;
  await queueMessage(
    {
      userId,
      channel: "email",
      to: user.email,
      templateKey: "staff_invite",
      vars: { imię: user.firstName, link },
      senderType: actorId ? "employee" : "system",
      senderId: actorId,
      inInbox: false,
    },
    tx,
  );
  return token;
}

export async function resendStaffInvite(actor: Actor, userId: string) {
  assertAdmin(actor);
  const member = await getStaffMember(actor, userId);
  if (member.status === "deactivated") throw new DomainError("invalid_state");
  await db.transaction(async (tx) => {
    await sendStaffInviteTx(tx, userId, actor.user.id);
    await recordAudit(tx, auditContext(actor), { entity: "employee", entityId: userId, action: "invite_resent" });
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
