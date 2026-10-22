import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { warsawDay, warsawTime } from "@/lib/calendar";
import { optOutByToken } from "@/server/campaigns/optout";
import { runCampaign } from "@/server/campaigns/send";
import { campaignResults, createCampaign, previewCampaign, saveCampaignDraft, scheduleCampaign, testSendCampaign } from "@/server/campaigns/service";
import { setClock } from "@/server/clock";
import { hasConsent, recordConsents } from "@/server/consents/service";
import { closeDb, db } from "@/server/db/client";
import { campaigns, customerProfiles, eventRsvps, events, outboundMessages, settings, users } from "@/server/db/schema";
import { eventForCustomer, rsvp, sendEventReminders } from "@/server/events/service";
import { stopProducer } from "@/server/jobs/boss";
import { deliverMessage } from "@/server/messaging/deliver";
import { createVehicle } from "@/server/vehicles/service";
import { actorFor, createCustomerRow, createStaff, resetDb } from "../helpers/db";

beforeEach(async () => {
  setClock(null);
  await resetDb();
});
afterAll(async () => {
  setClock(null);
  await stopProducer();
  await closeDb();
});

async function customer(i: number, opts: { vip?: boolean; make?: string; consent?: boolean }) {
  const admin = actorFor((await db.select().from(users).where(eq(users.email, "kuba@t.test")))[0]);
  const c = await createCustomerRow({ phone: `+4860100${String(1000 + i)}`, email: `k${i}@t.test`, firstName: `Klient${i}` });
  if (opts.vip) await db.update(customerProfiles).set({ vip: true }).where(eq(customerProfiles.userId, c.id));
  await createVehicle(admin, c.id, { make: opts.make ?? "Porsche", model: "911", origin: "eu" });
  if (opts.consent !== false) await recordConsents(db, c.id, { marketing_sms: true }, { method: "app" }, { actorId: c.id });
  return c;
}

describe("campaigns (spec §7, scenario 7)", () => {
  it("VIP + Porsche: consent and cap filtering, test send first, 20/day spreads 50 over 3 days, opt-out at once, results with cost", async () => {
    // A Tuesday morning, so the three sending days are Tue–Thu.
    setClock(() => warsawTime("2027-02-02", "08:00"));
    const kuba = await createStaff({ email: "kuba@t.test", role: "admin", firstName: "Kuba" });
    await db.update(users).set({ phone: "+48600999000" }).where(eq(users.id, kuba.id));
    const admin = actorFor({ ...kuba, phone: "+48600999000" }, { mfaAt: warsawTime("2027-02-02", "07:59") });
    await db.insert(settings).values({ key: "sms", value: { pricePerPartGrosze: 9 } });

    const vips: string[] = [];
    for (let i = 0; i < 50; i++) vips.push((await customer(i, { vip: true })).id);
    const noConsent = await customer(50, { vip: true, consent: false });
    const capped = await customer(51, { vip: true });
    await db.insert(outboundMessages).values({ userId: capped.id, channel: "sms", kind: "marketing", to: "+48601001051", bodyRendered: "x", status: "sent", createdAt: warsawTime("2027-01-28", "10:00") });
    await customer(52, { vip: false });
    await customer(53, { vip: true, make: "BMW" });

    const c = await createCampaign(admin, { name: "Przegląd przed sezonem", type: "offer" });
    await saveCampaignDraft(admin, c.id, {
      filter: { vip: "only", vehicle: { makes: ["Porsche"] } },
      channels: ["sms"],
      content: { sms: { text: "JKN Motors: {imię}, przegląd przed sezonem dla {pojazd}. Umów: {link}" } },
    });
    const preview = await previewCampaign(admin, c.id);
    expect(preview).toMatchObject({ matched: 52, recipients: 50, perChannel: { sms: 50 }, skipped: { no_consent: 1, cap_recent: 1 } });
    expect(preview.sample).toHaveLength(5);
    expect(preview.estimatedCostGrosze).toBeGreaterThan(0);

    await expect(scheduleCampaign(admin, c.id)).rejects.toMatchObject({ code: "test_send_required" });
    await testSendCampaign(admin, c.id);
    await scheduleCampaign(admin, c.id);
    const [scheduled] = await db.select().from(campaigns).where(eq(campaigns.id, c.id));
    expect(scheduled.status).toBe("scheduled");

    const run = await runCampaign(c.id, scheduled.nextRunAt!.toISOString());
    expect(run).toMatchObject({ outcome: "done", recipients: 50, messages: 50, days: 3 });
    const queued = await db.select().from(outboundMessages).where(eq(outboundMessages.campaignId, c.id));
    const perDay = new Map<string, number>();
    for (const m of queued) perDay.set(warsawDay(m.sendAfter!), (perDay.get(warsawDay(m.sendAfter!)) ?? 0) + 1);
    expect([...perDay.entries()].sort()).toEqual([["2027-02-02", 20], ["2027-02-03", 20], ["2027-02-04", 10]]);
    expect(queued.every((m) => m.kind === "marketing" && /\nRezygnacja: http/.test(m.bodyRendered))).toBe(true);
    expect(queued.some((m) => m.userId === noConsent.id || m.userId === capped.id)).toBe(false);

    // Opt-out from the last line of one message: consent withdrawn at once, the queued send withdrawn.
    const target = queued.find((m) => m.userId === vips[49])!;
    const token = target.bodyRendered.match(/Rezygnacja: \S+\/s\/(\S+)$/)![1];
    await optOutByToken(token);
    expect(await hasConsent(vips[49], "marketing_sms")).toBe(false);
    const [withdrawn] = await db.select().from(outboundMessages).where(eq(outboundMessages.id, target.id));
    expect(withdrawn.status).toBe("cancelled");

    // The worker delivers the rest.
    for (const m of queued) await deliverMessage(m.id, 0);
    const results = await campaignResults(admin, c.id);
    expect(results).toMatchObject({ recipients: 50, delivered: 49, cancelled: 1, optOuts: 1, skipped: { no_consent: 1, cap_recent: 1 } });
    const parts = (await db.select().from(outboundMessages).where(and(eq(outboundMessages.campaignId, c.id), eq(outboundMessages.status, "sent")))).reduce((n, m) => n + (m.smsParts ?? 0), 0);
    expect(results.smsCostGrosze).toBe(parts * 9);
    const [done] = await db.select().from(campaigns).where(eq(campaigns.id, c.id));
    expect(done.status).toBe("sent");
  });

  it("asks for 2FA again before sending", async () => {
    const kuba = await createStaff({ email: "kuba@t.test", role: "admin", firstName: "Kuba" });
    const stale = actorFor(kuba, { mfaAt: new Date(Date.now() - 60 * 60_000) });
    const c = await createCampaign(stale, { name: "News", type: "news" });
    await expect(scheduleCampaign(stale, c.id)).rejects.toMatchObject({ code: "step_up_required" });
  });
});

describe("events and RSVP (spec §7, scenario 8)", () => {
  it("RSVPs beyond capacity go to the waitlist; a cancellation promotes it; 'Będę' guests get the day-before reminder", async () => {
    setClock(() => warsawTime("2027-05-10", "10:00"));
    const kuba = await createStaff({ email: "kuba@t.test", role: "admin", firstName: "Kuba" });
    const admin = actorFor(kuba);
    const c = await createCampaign(admin, { name: "Cars & Coffee", type: "event" });
    const eventId = c.extras.eventId!;
    await db.update(events).set({ capacity: 3, plusOnesAllowed: 1, startsAt: warsawTime("2027-05-15", "10:00") }).where(eq(events.id, eventId));
    const a = await customer(1, {});
    const b = await customer(2, {});
    const d = await customer(3, {});
    const ctx = (id: string) => ({ actorId: id });

    expect((await rsvp(ctx(a.id), { eventId, customerId: a.id, going: true, guests: 1 })).status).toBe("yes"); // 2 places
    expect((await rsvp(ctx(b.id), { eventId, customerId: b.id, going: true, guests: 1 })).status).toBe("waitlist"); // 2 more would be 4 > 3
    expect((await rsvp(ctx(d.id), { eventId, customerId: d.id, going: true })).status).toBe("yes"); // 1 place left
    expect((await eventForCustomer(eventId, d.id)).placesLeft).toBe(0);
    await expect(rsvp(ctx(d.id), { eventId, customerId: d.id, going: true, guests: 2 })).rejects.toMatchObject({ code: "validation" });

    // A cancels: B (with a guest) fits now and is told.
    await rsvp(ctx(a.id), { eventId, customerId: a.id, going: false });
    const [bRow] = await db.select().from(eventRsvps).where(and(eq(eventRsvps.eventId, eventId), eq(eventRsvps.customerId, b.id)));
    expect(bRow.status).toBe("yes");
    expect((await db.select().from(outboundMessages).where(eq(outboundMessages.templateKey, "event_waitlist_promoted"))).map((m) => m.userId)).toContain(b.id);

    // The day before, at 08:00: reminders for "Będę" guests only, queued for 09:00 and sent once.
    setClock(() => warsawTime("2027-05-14", "08:00"));
    expect(await sendEventReminders()).toBe(2);
    expect(await sendEventReminders()).toBe(0);
    const reminders = await db.select().from(outboundMessages).where(eq(outboundMessages.templateKey, "event_reminder"));
    expect(new Set(reminders.map((m) => m.userId))).toEqual(new Set([b.id, d.id]));
    for (const m of reminders) expect(m.sendAfter?.toISOString()).toBe(warsawTime("2027-05-14", "09:00").toISOString());
  });

  it("a Monday event is reminded on Saturday, since Sunday has no sending", async () => {
    setClock(() => warsawTime("2027-05-12", "10:00"));
    const kuba = await createStaff({ email: "kuba@t.test", role: "admin", firstName: "Kuba" });
    const c = await createCampaign(actorFor(kuba), { name: "Wieczór z Porsche", type: "event" });
    const eventId = c.extras.eventId!;
    await db.update(events).set({ startsAt: warsawTime("2027-05-17", "18:00") }).where(eq(events.id, eventId));
    const a = await customer(1, {});
    await rsvp({ actorId: a.id }, { eventId, customerId: a.id, going: true });

    setClock(() => warsawTime("2027-05-14", "08:00")); // Friday: too early
    expect(await sendEventReminders()).toBe(0);
    setClock(() => warsawTime("2027-05-15", "08:00")); // Saturday
    expect(await sendEventReminders()).toBe(1);
    const [m] = await db.select().from(outboundMessages).where(eq(outboundMessages.templateKey, "event_reminder"));
    expect(m.bodyRendered).not.toMatch(/jutro/i);
  });
});
