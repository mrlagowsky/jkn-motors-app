import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { generate } from "otplib";
import { acceptStaffInvite, staffEnrollFinish, staffEnrollStart, staffPasswordStep } from "@/server/auth/staff-flows";
import { createSession, validateSessionToken } from "@/server/auth/sessions";
import { issueLinkToken } from "@/server/auth/tokens";
import { DEFAULT_EMPLOYEE_CAPABILITIES } from "@/server/authz/capabilities";
import { closeDb, db } from "@/server/db/client";
import { auditLog, authTokens, users } from "@/server/db/schema";
import { stopProducer } from "@/server/jobs/boss";
import {
  bootstrapStaff,
  changeOwnPassword,
  getStaffMember,
  inviteEmployee,
  recoverStaffAccess,
  resendStaffInvite,
  resetStaffAccess,
  updateEmployee,
} from "@/server/staff/service";
import { actorFor, createCustomerRow, createStaff, lastMessageTo, META, resetDb, TEST_PASSWORD } from "../helpers/db";

// Tests treat the fake providers as delivering; one test switches e-mail off like a live install without SMTP.
const live = vi.hoisted(() => ({ email: true }));
vi.mock("@/server/messaging/channels", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/server/messaging/channels")>();
  return { ...original, channelLive: (channel: "sms" | "email" | "push") => (channel === "email" ? live.email : original.channelLive(channel)) };
});

beforeEach(resetDb);
afterEach(() => {
  live.email = true;
});
afterAll(async () => {
  await stopProducer();
  await closeDb();
});

const tokenOf = (url: string) => new URL(url).searchParams.get("t")!;
const stale = (user: typeof users.$inferSelect) => actorFor(user, { mfaAt: new Date(Date.now() - 60 * 60_000) });

const auditOf = (userId: string) => db.select().from(auditLog).where(eq(auditLog.entityId, userId));
/** Entries of one transaction share created_at, so compare them as a sorted set. */
const actionsOf = async (userId: string) => (await auditOf(userId)).map((a) => a.action).sort();

/** Accept an invite link and finish 2FA enrollment, as the employee does on their phone. */
async function acceptAndEnroll(url: string, password: string) {
  const accepted = await acceptStaffInvite(tokenOf(url), password, password, META);
  if (!accepted.ok) throw new Error(`invite not accepted: ${accepted.reason}`);
  const setup = await staffEnrollStart(accepted.pendingToken);
  return staffEnrollFinish(accepted.pendingToken, await generate({ secret: setup!.secret }), META);
}

describe("invite link for the admin (staff-invite-link-unreachable)", () => {
  it("inviting returns the link once: it works, is audited as shown, and is e-mailed when e-mail is live", async () => {
    const admin = await createStaff({ email: "kuba@example.test", role: "admin" });
    const { userId, invite } = await inviteEmployee(actorFor(admin), {
      firstName: "Bartek",
      lastName: "Nowak",
      email: "Bartek@Example.test",
      role: "employee",
      capabilities: ["customers.create"],
    });
    expect(invite).toMatchObject({ userId, name: "Bartek Nowak", email: "bartek@example.test", emailSent: true });
    expect(invite.url).toMatch(/^http:\/\/localhost:3100\/zespol\/zaproszenie\?t=/);
    const days = (invite.expiresAt.getTime() - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(6.9);
    expect(days).toBeLessThan(7.1);
    // The same link went out by e-mail.
    expect((await lastMessageTo("bartek@example.test")).bodyRendered).toContain(invite.url);
    const audit = await auditOf(userId);
    expect(audit.map((a) => a.action).sort()).toEqual(["invite", "invite_link_shown"]);
    expect(audit.find((a) => a.action === "invite_link_shown")?.actorId).toBe(admin.id);
    expect(JSON.stringify(audit)).not.toContain(tokenOf(invite.url));

    expect((await acceptAndEnroll(invite.url, "bartek long password")).ok).toBe(true);
    const [row] = await db.select().from(users).where(eq(users.id, userId));
    expect(row.status).toBe("active");
  });

  it("without live e-mail nothing is queued and the admin is told to hand the link over", async () => {
    live.email = false;
    const admin = await createStaff({ email: "kuba@example.test", role: "admin" });
    const { invite } = await inviteEmployee(actorFor(admin), {
      firstName: "Krzysztof",
      lastName: "",
      email: "krzysztof@example.test",
      role: "employee",
      capabilities: [],
    });
    expect(invite.emailSent).toBe(false);
    expect(await lastMessageTo("krzysztof@example.test")).toBeUndefined();
    expect((await acceptAndEnroll(invite.url, "krzysztof long password")).ok).toBe(true);
  });

  it("a new link for an invited employee needs a fresh 2FA and replaces the old one", async () => {
    const admin = await createStaff({ email: "kuba@example.test", role: "admin" });
    const { userId, invite: first } = await inviteEmployee(actorFor(admin), {
      firstName: "Ola",
      lastName: "",
      email: "ola@example.test",
      role: "employee",
      capabilities: [],
    });
    await expect(resendStaffInvite(stale(admin), userId)).rejects.toMatchObject({ code: "step_up_required" });

    const second = await resendStaffInvite(actorFor(admin), userId);
    expect(second.url).not.toBe(first.url);
    expect(await acceptStaffInvite(tokenOf(first.url), "ola long password", "ola long password", META)).toMatchObject({
      ok: false,
      reason: "used",
    });
    expect(await actionsOf(userId)).toContain("invite_resent");
    expect((await acceptAndEnroll(second.url, "ola long password")).ok).toBe(true);
    // Once the account is active, "new link" is no longer the way in: that's the access reset.
    await expect(resendStaffInvite(actorFor(admin), userId)).rejects.toMatchObject({ code: "invalid_state" });
  });
});

describe("reset dostępu (no-staff-access-recovery, resend-invite-active-staff-reset)", () => {
  it("signs out everywhere, the old password and 2FA stop working, and the new link sets both anew", async () => {
    const admin = await createStaff({ email: "kuba@example.test", role: "admin" });
    const emp = await createStaff({ email: "emp@example.test" });
    const { token: session } = await createSession(db, { userId: emp.id, days: 30, mfa: true });
    const pending = await issueLinkToken(db, emp.id, "staff_invite", 60);

    await expect(resetStaffAccess(stale(admin), emp.id)).rejects.toMatchObject({ code: "step_up_required" });
    const link = await resetStaffAccess(actorFor(admin), emp.id);

    expect(await validateSessionToken(session)).toBeNull();
    expect(await staffPasswordStep("emp@example.test", TEST_PASSWORD, META)).toEqual({ ok: false, reason: "invalid" });
    const [old] = await db.select().from(authTokens).where(eq(authTokens.id, pending.id));
    expect(old.usedAt).not.toBeNull();
    const [row] = await db.select().from(users).where(eq(users.id, emp.id));
    expect(row).toMatchObject({ status: "active", passwordHash: null, totpSecretEnc: null, totpEnabledAt: null });
    const audit = await auditOf(emp.id);
    expect(audit.map((a) => a.action).sort()).toEqual(["access_reset", "invite_link_shown"]);
    expect(audit.find((a) => a.action === "access_reset")?.before).toMatchObject({ status: "active", hadPassword: true, had2fa: true });

    expect((await acceptAndEnroll(link.url, "a fresh long password")).ok).toBe(true);
    expect(await staffPasswordStep("emp@example.test", "a fresh long password", META)).toMatchObject({ ok: true, next: "verify" });
  });

  it("is refused for yourself, for deactivated accounts and for employees", async () => {
    const admin = await createStaff({ email: "kuba@example.test", role: "admin" });
    const emp = await createStaff({ email: "emp@example.test" });
    await expect(resetStaffAccess(actorFor(admin), admin.id)).rejects.toMatchObject({ code: "invalid_state" });
    await expect(resetStaffAccess(actorFor(emp), admin.id)).rejects.toMatchObject({ code: "forbidden" });
    await db.update(users).set({ status: "deactivated" }).where(eq(users.id, emp.id));
    await expect(resetStaffAccess(actorFor(admin), emp.id)).rejects.toMatchObject({ code: "invalid_state" });
  });
});

describe("console recovery and bootstrap (npm run admin:reset, admin:create)", () => {
  it("admin:reset brings back a locked-out, deactivated admin with a printed 7-day link and a system audit entry", async () => {
    const owner = await createStaff({ email: "owner@example.test", role: "admin" });
    const { token: session } = await createSession(db, { userId: owner.id, days: 30, mfa: true });
    await db.update(users).set({ status: "deactivated", deactivatedAt: new Date() }).where(eq(users.id, owner.id));

    const reset = await recoverStaffAccess(" OWNER@example.test ");
    expect(reset).toMatchObject({ userId: owner.id, role: "admin", reactivated: true, emailSent: false });
    const days = (reset.expiresAt.getTime() - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(6.9);
    expect(days).toBeLessThan(7.1);
    expect(await validateSessionToken(session)).toBeNull();
    // Printed on the console, not e-mailed.
    expect(await lastMessageTo("owner@example.test")).toBeUndefined();
    const [audit] = await db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.entityId, owner.id), eq(auditLog.action, "access_reset")));
    expect(audit.actorId).toBeNull();
    expect(audit.after).toMatchObject({ status: "active", via: "cli" });

    expect((await acceptAndEnroll(reset.url, "owner long password")).ok).toBe(true);
    const [row] = await db.select().from(users).where(eq(users.id, owner.id));
    expect(row.status).toBe("active");
  });

  it("admin:reset only knows staff accounts", async () => {
    await createCustomerRow({ phone: "+48600100400", email: "klient@example.test" });
    await expect(recoverStaffAccess("klient@example.test")).rejects.toMatchObject({ code: "not_found" });
    await expect(recoverStaffAccess("nobody@example.test")).rejects.toMatchObject({ code: "not_found" });
    await expect(recoverStaffAccess("not an e-mail")).rejects.toMatchObject({ code: "validation" });
  });

  it("admin:create makes an invited admin or employee and refuses an existing e-mail", async () => {
    const admin = await bootstrapStaff({ email: "Kuba@Example.test", firstName: " Kuba ", role: "admin" });
    expect(admin).toMatchObject({ email: "kuba@example.test", name: "Kuba", emailSent: true });
    expect((await lastMessageTo("kuba@example.test")).templateKey).toBe("staff_invite");
    const [row] = await db.select().from(users).where(eq(users.id, admin.userId));
    expect(row).toMatchObject({ role: "admin", status: "invited", capabilities: [] });
    expect(await auditOf(admin.userId)).toMatchObject([{ action: "bootstrap_admin", actorId: null }]);

    await expect(bootstrapStaff({ email: "kuba@example.test", firstName: "K", role: "employee" })).rejects.toMatchObject({
      code: "duplicate_email",
      details: { role: "admin" },
    });
    await createCustomerRow({ phone: "+48600100401", email: "klient@example.test" });
    await expect(bootstrapStaff({ email: "klient@example.test", firstName: "K", role: "employee" })).rejects.toMatchObject({
      code: "duplicate_email",
      details: { role: "customer" },
    });

    const emp = await bootstrapStaff({ email: "bartek@example.test", firstName: "Bartek", lastName: "Nowak", role: "employee" });
    const [empRow] = await db.select().from(users).where(eq(users.id, emp.userId));
    expect(empRow).toMatchObject({ role: "employee", lastName: "Nowak", capabilities: DEFAULT_EMPLOYEE_CAPABILITIES });
  });
});

describe("Profil → Zmień hasło (no-staff-password-reset, staff-profile-and-alerts-missing)", () => {
  const NEW = "a brand new long password";

  it("needs the current password, keeps this session and signs out the others", async () => {
    const emp = await createStaff({ email: "emp@example.test" });
    const here = await createSession(db, { userId: emp.id, days: 30, mfa: true });
    const elsewhere = await createSession(db, { userId: emp.id, days: 30, mfa: true });
    const pendingInvite = await issueLinkToken(db, emp.id, "staff_invite", 60);
    const actor = { ...actorFor(emp), sessionId: (await validateSessionToken(here.token))!.id };

    await expect(changeOwnPassword(actor, { current: "wrong password!!", password: NEW, confirm: NEW })).rejects.toMatchObject({
      code: "validation",
      details: { issues: [{ field: "current", code: "wrong_password" }] },
    });
    expect(await actionsOf(emp.id)).toEqual(["password_change_failed"]);

    await changeOwnPassword(actor, { current: TEST_PASSWORD, password: NEW, confirm: NEW });
    expect(await validateSessionToken(here.token)).not.toBeNull();
    expect(await validateSessionToken(elsewhere.token)).toBeNull();
    const [invite] = await db.select().from(authTokens).where(eq(authTokens.id, pendingInvite.id));
    expect(invite.usedAt).not.toBeNull();
    expect(await staffPasswordStep("emp@example.test", TEST_PASSWORD, META)).toEqual({ ok: false, reason: "invalid" });
    expect(await staffPasswordStep("emp@example.test", NEW, META)).toMatchObject({ ok: true });
    expect(await actionsOf(emp.id)).toContain("password_changed");
  });

  it("applies the invite password policy, and is rate limited", async () => {
    const emp = await createStaff({ email: "emp@example.test" });
    const actor = actorFor(emp);
    const issue = (field: string, code: string) => ({ code: "validation", details: { issues: [{ field, code }] } });
    await expect(changeOwnPassword(actor, { current: TEST_PASSWORD, password: NEW, confirm: "different" })).rejects.toMatchObject(
      issue("confirm", "password_mismatch"),
    );
    await expect(changeOwnPassword(actor, { current: TEST_PASSWORD, password: "short", confirm: "short" })).rejects.toMatchObject(
      issue("password", "password_too_short"),
    );
    await expect(
      changeOwnPassword(actor, { current: TEST_PASSWORD, password: TEST_PASSWORD, confirm: TEST_PASSWORD }),
    ).rejects.toMatchObject(issue("password", "password_unchanged"));
    // 5 attempts per 15 minutes; three are used above.
    await expect(changeOwnPassword(actor, { current: "wrong", password: NEW, confirm: NEW })).rejects.toMatchObject({ code: "validation" });
    await expect(changeOwnPassword(actor, { current: "wrong", password: NEW, confirm: NEW })).rejects.toMatchObject({ code: "validation" });
    await expect(changeOwnPassword(actor, { current: TEST_PASSWORD, password: NEW, confirm: NEW })).rejects.toMatchObject({
      code: "rate_limited",
    });
  });

  it("customers have no staff password", async () => {
    const customer = await createCustomerRow({ phone: "+48600100402" });
    await expect(changeOwnPassword(actorFor(customer), { current: "x", password: NEW, confirm: NEW })).rejects.toMatchObject({
      code: "forbidden",
    });
  });
});

describe("contact uniqueness across staff and customers (contact-uniqueness-across-roles)", () => {
  it("a phone or e-mail of another account is a field error, on invite and on edit", async () => {
    const admin = await createStaff({ email: "kuba@example.test", role: "admin" });
    await createCustomerRow({ phone: "+48600100300", email: "klient@example.test" });
    await expect(
      inviteEmployee(actorFor(admin), {
        firstName: "B",
        lastName: "",
        email: "klient@example.test",
        phone: "600 100 300",
        role: "employee",
        capabilities: [],
      }),
    ).rejects.toMatchObject({
      code: "validation",
      details: {
        issues: [
          { field: "email", code: "staff_email_taken" },
          { field: "phone", code: "staff_phone_taken" },
        ],
      },
    });

    const emp = await createStaff({ email: "emp@example.test" });
    const edit = (phone: string) => updateEmployee(actorFor(admin), emp.id, { firstName: "E", lastName: "", phone, role: "employee", capabilities: [] });
    await expect(edit("+48 600-100-300")).rejects.toMatchObject({
      code: "validation",
      details: { issues: [{ field: "phone", code: "staff_phone_taken" }] },
    });
    await edit("600100301");
    await edit("600 100 301"); // keeping your own number is fine
    const [row] = await db.select().from(users).where(eq(users.id, emp.id));
    expect(row.phone).toBe("+48600100301");
  });

  it("two admins inviting the same e-mail at once: one wins, the other gets the field error", async () => {
    const admin = await createStaff({ email: "kuba@example.test", role: "admin" });
    const input = { firstName: "Ola", lastName: "", email: "ola@example.test", role: "employee" as const, capabilities: [] };
    const results = await Promise.allSettled([inviteEmployee(actorFor(admin), input), inviteEmployee(actorFor(admin), input)]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const failed = results.find((r): r is PromiseRejectedResult => r.status === "rejected");
    expect(failed?.reason).toMatchObject({ code: "validation", details: { issues: [{ field: "email", code: "staff_email_taken" }] } });
  });
});

describe("malformed ids (malformed-id-500)", () => {
  it("a mistyped team link is not found, not a database error", async () => {
    const admin = await createStaff({ email: "kuba@example.test", role: "admin" });
    for (const id of ["not-a-uuid", "12345", "------------------------------------", "1234567-1234-1234-1234-1234567890abc"]) {
      await expect(getStaffMember(actorFor(admin), id)).rejects.toMatchObject({ code: "not_found" });
    }
    await expect(getStaffMember(actorFor(admin), "12345678-1234-1234-1234-1234567890ab")).rejects.toMatchObject({ code: "not_found" });
  });
});
