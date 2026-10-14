import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import {
  completeActivation,
  getActivation,
  requestCustomerSignIn,
  signInWithMagicLink,
  verifyCustomerCode,
} from "@/server/auth/customer-flows";
import { validateSessionToken } from "@/server/auth/sessions";
import { setClock } from "@/server/clock";
import { getConsents } from "@/server/consents/service";
import { closeDb, db } from "@/server/db/client";
import { consents, customerProfiles } from "@/server/db/schema";
import { stopProducer } from "@/server/jobs/boss";
import { createCustomerRow, codeIn, dbErrorOf, lastMessageTo, linkIn, META, resetDb } from "../helpers/db";

beforeEach(async () => {
  setClock(null);
  await resetDb();
});
afterAll(async () => {
  await stopProducer();
  await closeDb();
});

describe("customer sign-in (passwordless, spec §3 / §14)", () => {
  it("e-mail: sends a code and a magic link; the code signs in once", async () => {
    const customer = await createCustomerRow({ phone: "+48600000001", email: "ola@example.test" });
    const req = await requestCustomerSignIn("Ola@Example.test", META);
    expect(req.ok).toBe(true);
    if (!req.ok) return;
    expect(req.channel).toBe("email");

    const msg = await lastMessageTo("ola@example.test");
    expect(msg.templateKey).toBe("sign_in_code");
    expect(msg.inInbox).toBe(false);
    const code = codeIn(msg.bodyRendered)!;
    expect(linkIn(msg.bodyRendered)).toContain("/logowanie/link?t=");

    const ok = await verifyCustomerCode(req.challengeId, code, META);
    expect(ok.ok).toBe(true);
    if (!ok.ok) return;
    const session = await validateSessionToken(ok.sessionToken);
    expect(session?.user.id).toBe(customer.id);
    // 90-day device session (spec §3).
    const days = (session!.expiresAt.getTime() - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(89);

    // Single use: the code and the magic link are burned.
    expect((await verifyCustomerCode(req.challengeId, code, META)).ok).toBe(false);
    const link = new URL(linkIn(msg.bodyRendered)!);
    expect((await signInWithMagicLink(link.searchParams.get("t")!, META)).ok).toBe(false);
  });

  it("phone: sends the spec §6 SMS text", async () => {
    await createCustomerRow({ phone: "+48600000002" });
    const req = await requestCustomerSignIn("600 000 002", META);
    expect(req.ok && req.channel).toBe("sms");
    const msg = await lastMessageTo("+48600000002");
    expect(msg.bodyRendered).toMatch(/^\d{6} to Twój kod logowania do JKN Motors\. Ważny 10 minut\.$/);
  });

  it("5 wrong attempts lock the code (spec: 5 attempts)", async () => {
    await createCustomerRow({ phone: "+48600000003" });
    const req = await requestCustomerSignIn("+48600000003", META);
    if (!req.ok) throw new Error("request failed");
    const real = codeIn((await lastMessageTo("+48600000003")).bodyRendered)!;
    const wrong = real === "000000" ? "111111" : "000000";
    for (let i = 0; i < 4; i++) expect(await verifyCustomerCode(req.challengeId, wrong, META)).toMatchObject({ reason: "invalid" });
    expect(await verifyCustomerCode(req.challengeId, wrong, META)).toMatchObject({ reason: "too_many_attempts" });
    expect(await verifyCustomerCode(req.challengeId, real, META)).toMatchObject({ ok: false, reason: "too_many_attempts" });
  });

  it("codes expire after 10 minutes", async () => {
    await createCustomerRow({ phone: "+48600000004" });
    const req = await requestCustomerSignIn("+48600000004", META);
    if (!req.ok) throw new Error("request failed");
    const code = codeIn((await lastMessageTo("+48600000004")).bodyRendered)!;
    const later = new Date(Date.now() + 11 * 60_000);
    setClock(() => later);
    expect(await verifyCustomerCode(req.challengeId, code, META)).toMatchObject({ ok: false, reason: "expired" });
  });

  it("does not reveal whether an account exists", async () => {
    const req = await requestCustomerSignIn("nobody@example.test", META);
    expect(req.ok).toBe(true);
    if (!req.ok) return;
    expect(await lastMessageTo("nobody@example.test")).toBeUndefined();
    expect((await verifyCustomerCode(req.challengeId, "123456", META)).ok).toBe(false);
  });

  it("rate-limits sign-in requests per identifier", async () => {
    await createCustomerRow({ phone: "+48600000005" });
    const results = [];
    for (let i = 0; i < 6; i++) results.push(await requestCustomerSignIn("+48600000005", { ...META, ip: `10.0.0.${i}` }));
    expect(results.slice(0, 5).every((r) => r.ok)).toBe(true);
    expect(results[5]).toMatchObject({ ok: false, reason: "rate_limited" });
  });

  it("staff cannot use the customer sign-in", async () => {
    const { createStaff } = await import("../helpers/db");
    await createStaff({ email: "staff@example.test" });
    await requestCustomerSignIn("staff@example.test", META);
    expect(await lastMessageTo("staff@example.test")).toBeUndefined();
  });
});

describe("activation (spec §3)", () => {
  it("confirms name and consents (all off by default), then signs in; the link is single use", async () => {
    const customer = await createCustomerRow({ phone: "+48600000010", email: "jan@example.test", activated: false });
    const { issueLinkToken } = await import("@/server/auth/tokens");
    const { token } = await issueLinkToken(db, customer.id, "activation", 7 * 24 * 60);

    const view = await getActivation(token);
    expect(view.ok).toBe(true);
    const [opened] = await db.select().from(customerProfiles).where(eq(customerProfiles.userId, customer.id));
    expect(opened.inviteStatus).toBe("opened");

    const res = await completeActivation(
      token,
      {
        firstName: "Jan",
        lastName: "Nowak",
        consents: { service_reminders: true, marketing_sms: false, marketing_email: false, media_use: false },
      },
      META,
    );
    expect(res.ok).toBe(true);
    const state = await getConsents(customer.id);
    expect(state.service_reminders).toMatchObject({ granted: true, method: "app" });
    expect(state.marketing_sms.granted).toBe(false);
    expect(state.media_use.granted).toBe(false);
    // Only changed values are written: one row (service_reminders).
    expect(await db.select().from(consents).where(eq(consents.userId, customer.id))).toHaveLength(1);

    const again = await completeActivation(token, { firstName: "X", lastName: "", consents: { service_reminders: false, marketing_sms: false, marketing_email: false, media_use: false } }, META);
    expect(again).toMatchObject({ ok: false, reason: "used" });
  });

  it("consents are append-only in the database", async () => {
    const customer = await createCustomerRow({ phone: "+48600000011" });
    await db.insert(consents).values({ userId: customer.id, type: "marketing_sms", granted: true, policyVersion: "draft", method: "app" });
    expect(await dbErrorOf(db.update(consents).set({ granted: false }))).toMatch(/append-only/);
    expect(await dbErrorOf(db.delete(consents))).toMatch(/append-only/);
  });
});
