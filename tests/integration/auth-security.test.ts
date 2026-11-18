import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { completeActivation, completeActivationSignedIn, getActivation, requestCustomerSignIn, verifyCustomerCode } from "@/server/auth/customer-flows";
import { hashToken } from "@/server/auth/crypto";
import { LIMITS, limitCustomerAction } from "@/server/auth/rate-limit";
import { isSameOrigin } from "@/server/auth/request-actor";
import { createSession, validateSessionToken } from "@/server/auth/sessions";
import { acceptStaffInvite, staffEnrollStart, staffPasswordStep, staffStepUp, staffVerifyTotp } from "@/server/auth/staff-flows";
import { issueLinkToken } from "@/server/auth/tokens";
import { setClock } from "@/server/clock";
import { closeDb, db } from "@/server/db/client";
import { auditLog, authTokens, consents, customerProfiles, pushSubscriptions, rateLimitHits, users } from "@/server/db/schema";
import { stopProducer } from "@/server/jobs/boss";
import { MAX_PUSH_SUBSCRIPTIONS, removePushSubscription, savePushSubscription } from "@/server/notify/push";
import { actorFor, codeIn, createCustomerRow, createStaff, lastMessageTo, META, resetDb, TEST_PASSWORD, totpFor } from "../helpers/db";

beforeEach(async () => {
  setClock(null);
  await resetDb();
});
afterAll(async () => {
  setClock(null);
  await stopProducer();
  await closeDb();
});

const NO_IP = { ip: null, userAgent: "vitest" };
const minutes = (n: number) => n * 60_000;

/** Fill a limit as if it had been used up by others. */
async function exhaust(limit: { key: string; max: number }) {
  const key = hashToken(`rl:${limit.key}`);
  await db.insert(rateLimitHits).values(Array.from({ length: limit.max }, () => ({ key, at: new Date() })));
}

async function auditActions(action: string) {
  return db.select().from(auditLog).where(eq(auditLog.action, action));
}

describe("sign-in limits that don't depend on the client's address", () => {
  it("caps the codes one phone can be sent in a day, even spread over the day", async () => {
    await createCustomerRow({ phone: "+48600000101" });
    let t = Date.now();
    setClock(() => new Date(t));
    for (let round = 0; round < 4; round++) {
      for (let i = 0; i < 5; i++) expect((await requestCustomerSignIn("+48600000101", { ...META, ip: `10.1.${round}.${i}` })).ok).toBe(true);
      t += minutes(16);
    }
    expect(await requestCustomerSignIn("+48600000101", { ...META, ip: "10.9.9.9" })).toMatchObject({ ok: false, reason: "rate_limited" });
  });

  it("a ceiling for everyone holds when addresses rotate or are unknown", async () => {
    await exhaust(LIMITS.signInRequestAll());
    expect(await requestCustomerSignIn("nowy@example.test", { ...META, ip: "198.51.100.77" })).toMatchObject({ ok: false, reason: "rate_limited" });
    await exhaust(LIMITS.codeAttemptAll());
    expect(await verifyCustomerCode(crypto.randomUUID(), "123456", NO_IP)).toMatchObject({ ok: false, reason: "rate_limited" });
  });

  it("an unknown address is not one shared bucket for every customer", async () => {
    // 30 per address per 15 minutes would otherwise lock out the whole workshop behind TRUSTED_PROXY=none.
    for (let i = 0; i < 35; i++) expect((await requestCustomerSignIn(`klient${i}@example.test`, NO_IP)).ok).toBe(true);
  });

  it("per-address limits count IPv6 per /64", async () => {
    await exhaust(LIMITS.signInRequestPerIp("2001:db8:5:6::1"));
    expect(await requestCustomerSignIn("a@example.test", { ...META, ip: "2001:db8:5:6:ffff::42" })).toMatchObject({ reason: "rate_limited" });
    expect((await requestCustomerSignIn("b@example.test", { ...META, ip: "2001:db8:5:7::1" })).ok).toBe(true);
  });
});

describe("code answers don't reveal which phones and e-mails have an account", () => {
  async function answers(identifier: string) {
    const req = await requestCustomerSignIn(identifier, META);
    if (!req.ok) throw new Error("request failed");
    const out: string[] = [];
    for (let i = 0; i < 6; i++) {
      const r = await verifyCustomerCode(req.challengeId, "000000", META);
      out.push(r.ok ? "ok" : r.reason);
    }
    return { out, challengeId: req.challengeId };
  }

  it("unknown and real identifiers answer the same, through attempts and expiry", async () => {
    await createCustomerRow({ phone: "+48600000201" });
    const t = Date.now();
    setClock(() => new Date(t));
    const real = await answers("+48600000201");
    const unknown = await answers("+48600000202");
    // (A real code that happened to be 000000 would sign in; one in a million.)
    expect(unknown.out).toEqual(real.out);
    expect(real.out).toEqual(["invalid", "invalid", "invalid", "invalid", "too_many_attempts", "too_many_attempts"]);

    // Fresh challenges, checked after they expired and again a day later.
    const realReq = await requestCustomerSignIn("+48600000201", META);
    const unknownReq = await requestCustomerSignIn("+48600000202", META);
    if (!realReq.ok || !unknownReq.ok) throw new Error("request failed");
    setClock(() => new Date(t + minutes(11)));
    expect(await verifyCustomerCode(realReq.challengeId, "000000", META)).toMatchObject({ reason: "expired" });
    expect(await verifyCustomerCode(unknownReq.challengeId, "000000", META)).toMatchObject({ reason: "expired" });
    setClock(() => new Date(t + minutes(11 + 25 * 60)));
    expect(await verifyCustomerCode(realReq.challengeId, "000000", META)).toMatchObject({ reason: "invalid" });
    expect(await verifyCustomerCode(unknownReq.challengeId, "000000", META)).toMatchObject({ reason: "invalid" });
  });

  it("a made-up challenge id is just invalid", async () => {
    expect(await verifyCustomerCode(crypto.randomUUID(), "123456", META)).toMatchObject({ ok: false, reason: "invalid" });
  });
});

describe("step-up 2FA: wrong codes count per employee", () => {
  async function staffSession(email: string) {
    const staff = await createStaff({ email, role: "admin" });
    const { token } = await createSession(db, { userId: staff.id, days: 30, mfa: true });
    const session = (await validateSessionToken(token))!;
    return { staff, token, session };
  }

  it("the fifth wrong code within 15 minutes signs this session out; every failure is audited", async () => {
    const { staff, token, session } = await staffSession("kuba@example.test");
    const good = await totpFor(staff.id);
    const wrong = good === "000000" ? "111111" : "000000";
    // Changing addresses doesn't help.
    for (let i = 0; i < 4; i++) expect(await staffStepUp(session.id, staff.id, wrong, { ...META, ip: `10.2.0.${i}` })).toBe("invalid");
    expect(await validateSessionToken(token)).not.toBeNull();
    expect(await staffStepUp(session.id, staff.id, wrong, { ...META, ip: "10.2.0.9" })).toBe("locked");
    expect(await validateSessionToken(token)).toBeNull();
    expect(await auditActions("step_up_failed")).toHaveLength(5);
    expect(await auditActions("step_up_locked")).toHaveLength(1);

    // Another session of the same employee can't keep guessing either.
    const { token: second } = await createSession(db, { userId: staff.id, days: 30, mfa: true });
    const other = (await validateSessionToken(second))!;
    expect(await staffStepUp(other.id, staff.id, good, META)).toBe("locked");
    expect(await validateSessionToken(second)).toBeNull();
  });

  it("a right code doesn't count against the limit", async () => {
    const { staff, session } = await staffSession("ola@example.test");
    const wrong = (await totpFor(staff.id)) === "000000" ? "111111" : "000000";
    for (let i = 0; i < 3; i++) expect(await staffStepUp(session.id, staff.id, wrong, META)).toBe("invalid");
    expect(await staffStepUp(session.id, staff.id, await totpFor(staff.id), META)).toBe(true);
    expect(await staffStepUp(session.id, staff.id, wrong, META)).toBe("invalid");
    expect(await auditActions("step_up")).toHaveLength(1);
  });
});

describe("a TOTP secret sealed with another SESSION_SECRET is refused, not a server error", () => {
  function tampered(sealed: string) {
    const [iv, tag, ct] = sealed.split(".");
    return [iv, tag.startsWith("A") ? `B${tag.slice(1)}` : `A${tag.slice(1)}`, ct].join(".");
  }

  it("sign-in answers 'invalid code'; enrollment starts over with a new secret", async () => {
    const staff = await createStaff({ email: "moved@example.test" });
    await db.update(users).set({ totpSecretEnc: tampered(staff.totpSecretEnc!) }).where(eq(users.id, staff.id));
    const step = await staffPasswordStep("moved@example.test", TEST_PASSWORD, META);
    if (!step.ok) throw new Error("password step failed");
    expect(await staffVerifyTotp(step.pendingToken, "123456", META)).toEqual({ ok: false, reason: "invalid_code" });
    expect(await auditActions("totp_failed")).toHaveLength(1);

    const { token: sessionToken } = await createSession(db, { userId: staff.id, days: 1, mfa: true });
    const session = (await validateSessionToken(sessionToken))!;
    expect(await staffStepUp(session.id, staff.id, "123456", META)).toBe("invalid");

    const fresh = await createStaff({ email: "enroll@example.test", withTotp: false });
    const sealed = (await import("@/server/auth/totp")).newTotpSecret().sealed;
    await db.update(users).set({ totpSecretEnc: tampered(sealed) }).where(eq(users.id, fresh.id));
    const { token } = await issueLinkToken(db, fresh.id, "mfa_pending", 10);
    const setup = await staffEnrollStart(token);
    expect(setup?.uri).toMatch(/^otpauth:\/\/totp\//);
    const [row] = await db.select().from(users).where(eq(users.id, fresh.id));
    expect(row.totpSecretEnc).not.toBe(tampered(sealed));
  });
});

describe("the activation link stops working once the account is active", () => {
  const consentsOff = { service_reminders: false, marketing_sms: false, marketing_email: false, media_use: false };

  it("activating with one link revokes every other invite link", async () => {
    const customer = await createCustomerRow({ phone: "+48600000301", activated: false });
    const first = await issueLinkToken(db, customer.id, "activation", 60);
    const second = await issueLinkToken(db, customer.id, "activation", 60);
    expect((await completeActivation(first.token, { firstName: "Jan", lastName: "N", consents: consentsOff }, META)).ok).toBe(true);
    expect(await getActivation(second.token)).toMatchObject({ ok: false, reason: "used" });
    expect(await completeActivation(second.token, { firstName: "X", lastName: "", consents: consentsOff }, META)).toMatchObject({ ok: false, reason: "used" });
  });

  it("finishing activation in-app revokes the link", async () => {
    const customer = await createCustomerRow({ phone: "+48600000302", activated: false });
    const { token } = await issueLinkToken(db, customer.id, "activation", 60);
    await completeActivationSignedIn(customer.id, { firstName: "Ola", lastName: "K", consents: consentsOff }, META);
    expect(await getActivation(token)).toMatchObject({ ok: false, reason: "used" });
  });

  it("a link of an already active account never re-runs activation", async () => {
    const customer = await createCustomerRow({ phone: "+48600000303" });
    await db.insert(consents).values({ userId: customer.id, type: "service_reminders", granted: true, policyVersion: "draft", method: "in_person_staff_device" });
    const [before] = await db.select().from(customerProfiles).where(eq(customerProfiles.userId, customer.id));
    const { token } = await issueLinkToken(db, customer.id, "activation", 60);
    expect(await getActivation(token)).toMatchObject({ ok: false, reason: "used" });
    expect(await completeActivation(token, { firstName: "Inny", lastName: "", consents: consentsOff }, META)).toMatchObject({ ok: false, reason: "used" });
    const [after] = await db.select().from(customerProfiles).where(eq(customerProfiles.userId, customer.id));
    expect(after.activatedAt).toEqual(before.activatedAt);
    expect(await db.select().from(consents).where(eq(consents.userId, customer.id))).toHaveLength(1);
    const [u] = await db.select().from(users).where(eq(users.id, customer.id));
    expect(u.firstName).toBe("Klient");
  });

  it("signing in with a code to an active account revokes a leftover link", async () => {
    const customer = await createCustomerRow({ phone: "+48600000304" });
    await issueLinkToken(db, customer.id, "activation", 60);
    const req = await requestCustomerSignIn("+48600000304", META);
    if (!req.ok) throw new Error("request failed");
    const res = await verifyCustomerCode(req.challengeId, codeIn((await lastMessageTo("+48600000304")).bodyRendered)!, META);
    expect(res.ok).toBe(true);
    const open = await db
      .select()
      .from(authTokens)
      .where(and(eq(authTokens.userId, customer.id), eq(authTokens.purpose, "activation")));
    expect(open.every((t) => t.usedAt !== null)).toBe(true);
  });
});

describe("staff invite acceptance (public page)", () => {
  it("checks the invite before the password work, and is rate-limited", async () => {
    // A bad link answers "invalid" even with a weak or mismatched password: no hashing for it.
    expect(await acceptStaffInvite("nonsense", "short", "other", META)).toEqual({ ok: false, reason: "invalid" });
    for (let i = 0; i < 9; i++) await acceptStaffInvite(`nonsense${i}`, "x", "x", META);
    expect(await acceptStaffInvite("nonsense", "x", "x", META)).toEqual({ ok: false, reason: "rate_limited" });

    const [invited] = await db.insert(users).values({ role: "employee", status: "invited", firstName: "Nowy", email: "nowy@example.test" }).returning();
    const { token } = await issueLinkToken(db, invited.id, "staff_invite", 60);
    expect((await acceptStaffInvite(token, "a long enough password", "a long enough password", { ...META, ip: "10.3.0.1" })).ok).toBe(true);
  });
});

describe("push subscriptions", () => {
  const sub = (n: number, host = "fcm.googleapis.com") => ({
    endpoint: `https://${host}/fcm/send/device-${n}`,
    keys: { p256dh: `B${"x".repeat(86)}`, auth: "a".repeat(22) },
  });

  it("only real push services; at most a few devices per account, newest kept", async () => {
    const customer = await createCustomerRow({ phone: "+48600000401" });
    const actor = actorFor(customer);
    await expect(savePushSubscription(actor, sub(0, "192.168.1.10"))).rejects.toMatchObject({ code: "validation" });
    await expect(savePushSubscription(actor, sub(0, "evil.example"))).rejects.toMatchObject({ code: "validation" });

    let t = Date.now();
    for (let i = 0; i < MAX_PUSH_SUBSCRIPTIONS + 2; i++) {
      setClock(() => new Date(t));
      await savePushSubscription(actor, sub(i));
      t += 1000;
    }
    const rows = await db.select().from(pushSubscriptions).where(eq(pushSubscriptions.userId, customer.id));
    expect(rows).toHaveLength(MAX_PUSH_SUBSCRIPTIONS);
    expect(rows.map((r) => r.endpoint)).not.toContain(sub(0).endpoint);
    expect(rows.map((r) => r.endpoint)).toContain(sub(MAX_PUSH_SUBSCRIPTIONS + 1).endpoint);
  });

  it("a shared phone: the device follows whoever signs in; sign-out unbinds it", async () => {
    const a = await createCustomerRow({ phone: "+48600000402" });
    const b = await createCustomerRow({ phone: "+48600000403" });
    await savePushSubscription(actorFor(a), sub(1));
    await savePushSubscription(actorFor(b), sub(1));
    const [row] = await db.select().from(pushSubscriptions).where(eq(pushSubscriptions.endpoint, sub(1).endpoint));
    expect(row.userId).toBe(b.id);
    // Someone else can't unbind it.
    await removePushSubscription(actorFor(a), sub(1).endpoint);
    expect(await db.select().from(pushSubscriptions)).toHaveLength(1);
    await removePushSubscription(actorFor(b), sub(1).endpoint);
    expect(await db.select().from(pushSubscriptions)).toHaveLength(0);
  });
});

describe("per-customer caps on bookings, reschedules, requests and questions", () => {
  it("five in ten minutes, twenty a day; refused actions don't count", async () => {
    const customer = await createCustomerRow({ phone: "+48600000501" });
    const actor = actorFor(customer);
    let t = Date.now();
    setClock(() => new Date(t));
    // A failing action gives its slot back.
    for (let i = 0; i < 3; i++) await expect(limitCustomerAction(actor, "question", () => Promise.reject(new Error("nope")))).rejects.toThrow("nope");
    for (let i = 0; i < 5; i++) await limitCustomerAction(actor, "question", async () => i);
    await expect(limitCustomerAction(actor, "question", async () => 0)).rejects.toMatchObject({ code: "rate_limited" });
    // Other kinds have their own allowance.
    expect(await limitCustomerAction(actor, "booking", async () => "ok")).toBe("ok");
    for (let round = 1; round < 4; round++) {
      t += minutes(11);
      for (let i = 0; i < 5; i++) await limitCustomerAction(actor, "question", async () => i);
    }
    t += minutes(11);
    await expect(limitCustomerAction(actor, "question", async () => 0)).rejects.toMatchObject({ code: "rate_limited" });
    // Another customer is unaffected.
    const other = await createCustomerRow({ phone: "+48600000502" });
    expect(await limitCustomerAction(actorFor(other), "question", async () => "ok")).toBe("ok");
  });
});

describe("same-origin check for uploads", () => {
  const req = (origin: string | null, host: string) =>
    new Request("http://127.0.0.1:3000/api/upload", { method: "POST", headers: { host, ...(origin ? { origin } : {}) } });

  it("accepts the address the phone opened, refuses other sites", () => {
    expect(isSameOrigin(req("http://localhost:3100", "elsewhere"))).toBe(true); // APP_URL
    expect(isSameOrigin(req("https://serwis.example", "serwis.example"))).toBe(true);
    expect(isSameOrigin(req("https://evil.example", "serwis.example"))).toBe(false);
    expect(isSameOrigin(req("null", "serwis.example"))).toBe(false);
  });
});
