import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { staffPasswordStep, staffStepUp, staffVerifyTotp, acceptStaffInvite, staffEnrollStart, staffEnrollFinish } from "@/server/auth/staff-flows";
import { createSession, validateSessionToken } from "@/server/auth/sessions";
import { issueLinkToken } from "@/server/auth/tokens";
import { createCustomer } from "@/server/customers/service";
import { closeDb, db } from "@/server/db/client";
import { users } from "@/server/db/schema";
import { stopProducer } from "@/server/jobs/boss";
import { deactivateEmployee, inviteEmployee, updateEmployee, resetEmployee2fa } from "@/server/staff/service";
import { generate } from "otplib";
import { actorFor, createStaff, lastMessageTo, META, resetDb, TEST_PASSWORD, totpFor } from "../helpers/db";

beforeEach(resetDb);
afterAll(async () => {
  await stopProducer();
  await closeDb();
});

describe("staff sign-in: password + mandatory TOTP (spec §14)", () => {
  it("password then TOTP creates a 30-day session; a replayed code is rejected", async () => {
    const staff = await createStaff({ email: "krzysztof@example.test" });
    const step = await staffPasswordStep("krzysztof@example.test", TEST_PASSWORD, META);
    expect(step).toMatchObject({ ok: true, next: "verify" });
    if (!step.ok) return;

    const code = await totpFor(staff.id);
    const res = await staffVerifyTotp(step.pendingToken, code, META);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const session = await validateSessionToken(res.sessionToken);
    expect(session?.user.role).toBe("employee");
    expect(session?.mfaAt).not.toBeNull();
    const days = (session!.expiresAt.getTime() - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(29);
    expect(days).toBeLessThan(31);

    // Same code again (replay) fails even with a fresh password step.
    const step2 = await staffPasswordStep("krzysztof@example.test", TEST_PASSWORD, META);
    if (!step2.ok) throw new Error("password step failed");
    expect(await staffVerifyTotp(step2.pendingToken, code, META)).toMatchObject({ ok: false, reason: "invalid_code" });
  });

  it("wrong password and unknown e-mail give the same answer", async () => {
    await createStaff({ email: "a@example.test" });
    expect(await staffPasswordStep("a@example.test", "wrong password!!", META)).toEqual({ ok: false, reason: "invalid" });
    expect(await staffPasswordStep("nobody@example.test", "wrong password!!", META)).toEqual({ ok: false, reason: "invalid" });
  });

  it("a staff session without the second factor is not valid", async () => {
    const staff = await createStaff({ email: "b@example.test" });
    const { token } = await createSession(db, { userId: staff.id, days: 30, mfa: false });
    expect(await validateSessionToken(token)).toBeNull();
  });

  it("invite → password (≥12 chars) → TOTP enrollment → active", async () => {
    const [invited] = await db
      .insert(users)
      .values({ role: "employee", status: "invited", firstName: "Nowy", email: "nowy@example.test" })
      .returning();
    const { token } = await issueLinkToken(db, invited.id, "staff_invite", 60);
    expect(await acceptStaffInvite(token, "short", "short", META)).toMatchObject({ ok: false, reason: "too_short" });
    expect(await acceptStaffInvite(token, "a long enough password", "different", META)).toMatchObject({ ok: false, reason: "mismatch" });
    const accepted = await acceptStaffInvite(token, "a long enough password", "a long enough password", META);
    expect(accepted.ok).toBe(true);
    if (!accepted.ok) return;
    const setup = await staffEnrollStart(accepted.pendingToken);
    expect(setup?.uri).toMatch(/^otpauth:\/\/totp\//);
    const done = await staffEnrollFinish(accepted.pendingToken, await generate({ secret: setup!.secret }), META);
    expect(done.ok).toBe(true);
    const [u] = await db.select().from(users).where(eq(users.id, invited.id));
    expect(u.status).toBe("active");
    expect(u.totpEnabledAt).not.toBeNull();
  });
});

describe("team rules (spec §2, §15 scenario 9)", () => {
  it("deactivating an employee revokes their sessions immediately and keeps the record", async () => {
    const admin = await createStaff({ email: "kuba@example.test", role: "admin" });
    const emp = await createStaff({ email: "emp@example.test" });
    const { token } = await createSession(db, { userId: emp.id, days: 30, mfa: true });
    expect(await validateSessionToken(token)).not.toBeNull();

    await deactivateEmployee(actorFor(admin), emp.id);
    expect(await validateSessionToken(token)).toBeNull();
    const [row] = await db.select().from(users).where(eq(users.id, emp.id));
    expect(row.status).toBe("deactivated");
    expect(row.firstName).toBe("Test"); // name stays on records
    expect(await staffPasswordStep("emp@example.test", TEST_PASSWORD, META)).toMatchObject({ ok: false });
  });

  it("the last active admin cannot be deactivated or demoted", async () => {
    const admin = await createStaff({ email: "only@example.test", role: "admin" });
    await expect(deactivateEmployee(actorFor(admin), admin.id)).rejects.toMatchObject({ code: "last_admin" });
    await expect(
      updateEmployee(actorFor(admin), admin.id, { firstName: "Kuba", lastName: "", role: "employee", capabilities: [] }),
    ).rejects.toMatchObject({ code: "last_admin" });

    const second = await createStaff({ email: "second@example.test", role: "admin" });
    await deactivateEmployee(actorFor(second), admin.id);
    const [row] = await db.select().from(users).where(eq(users.id, admin.id));
    expect(row.status).toBe("deactivated");
  });

  it("role changes and new employees require a fresh 2FA (step-up)", async () => {
    const admin = await createStaff({ email: "kuba2@example.test", role: "admin" });
    const stale = actorFor(admin, { mfaAt: new Date(Date.now() - 60 * 60_000) });
    await expect(
      inviteEmployee(stale, { firstName: "X", lastName: "", email: "x@example.test", role: "employee", capabilities: [] }),
    ).rejects.toMatchObject({ code: "step_up_required" });

    const { token } = await createSession(db, { userId: admin.id, days: 30, mfa: true });
    const session = await validateSessionToken(token);
    expect(await staffStepUp(session!.id, admin.id, await totpFor(admin.id), META)).toBe(true);

    await inviteEmployee(actorFor(admin), {
      firstName: "Asystent",
      lastName: "",
      email: "asystent@example.test",
      role: "employee",
      capabilities: ["customers.create"],
    });
    const invite = await lastMessageTo("asystent@example.test");
    expect(invite.templateKey).toBe("staff_invite");
    expect(invite.bodyRendered).toContain("/zespol/zaproszenie?t=");
  });

  it("lost phone: reset 2FA revokes sessions and forces re-enrollment", async () => {
    const admin = await createStaff({ email: "kuba3@example.test", role: "admin" });
    const emp = await createStaff({ email: "emp3@example.test" });
    const { token } = await createSession(db, { userId: emp.id, days: 30, mfa: true });
    await resetEmployee2fa(actorFor(admin), emp.id);
    expect(await validateSessionToken(token)).toBeNull();
    const step = await staffPasswordStep("emp3@example.test", TEST_PASSWORD, META);
    expect(step).toMatchObject({ ok: true, next: "enroll" });
  });

  it("employees are not admins", async () => {
    const emp = await createStaff({ email: "emp4@example.test", capabilities: ["customers.create"] });
    await expect(deactivateEmployee(actorFor(emp), emp.id)).rejects.toMatchObject({ code: "forbidden" });
  });
});

describe("customers.create capability is enforced on the server", () => {
  it("an employee without it cannot create customers; with it they can, and the invite goes out", async () => {
    const without = await createStaff({ email: "noperm@example.test", capabilities: [] });
    await expect(
      createCustomer(actorFor(without), { firstName: "A", lastName: "B", phone: "600100200" }),
    ).rejects.toMatchObject({ code: "forbidden" });

    const withCap = await createStaff({ email: "perm@example.test", capabilities: ["customers.create"] });
    const { invite } = await createCustomer(actorFor(withCap), {
      firstName: "Marcin",
      lastName: "Kowalski",
      phone: "600 100 200",
      email: "marcin@example.test",
    });
    expect(invite).toEqual({ channel: "email", to: "marcin@example.test" });
    const msg = await lastMessageTo("marcin@example.test");
    expect(msg.subject).toBe("Twoje konto JKN Motors jest gotowe");
    expect(msg.bodyRendered).toContain("Cześć Marcin");

    // Duplicate phone in any format triggers the warning.
    await expect(
      createCustomer(actorFor(withCap), { firstName: "M", lastName: "K", phone: "+48 600-100-200" }),
    ).rejects.toMatchObject({ code: "duplicate_phone" });
  });

  it("without an e-mail the invite goes by SMS; company customers need a valid NIP", async () => {
    const admin = await createStaff({ email: "adm@example.test", role: "admin" });
    const { invite } = await createCustomer(actorFor(admin), { firstName: "Tomek", lastName: "Z", phone: "600100201" });
    expect(invite.channel).toBe("sms");
    await expect(
      createCustomer(actorFor(admin), { firstName: "F", lastName: "Z", phone: "600100202", type: "company", companyName: "Import USA", nip: "1234567890" }),
    ).rejects.toMatchObject({ code: "validation" });
  });
});
