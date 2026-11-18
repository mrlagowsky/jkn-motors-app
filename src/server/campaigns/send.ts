import { and, count, eq, lte } from "drizzle-orm";
import { allowedWindow, warsawDay, warsawTime, type QuietHours } from "@/lib/calendar";
import { now } from "../clock";
import { db, type Tx } from "../db/client";
import { campaignRecipients, campaigns, events, outboundMessages, type CampaignSchedule } from "../db/schema";
import { enqueue } from "../jobs/boss";
import { QUEUES, type CampaignRunJob } from "../jobs/queues";
import { queueMessage } from "../messaging/outbound";
import { getSettings } from "../settings/service";
import { eligibility, firstMatchingCar, matchAudience } from "./audience";
import { renderCampaignMessage } from "./render";

type Campaign = typeof campaigns.$inferSelect;

/** Next run: now, at a given time, or every year on a date (Warsaw). */
export function nextRunFor(schedule: CampaignSchedule, from: Date): Date | null {
  if (schedule.mode === "now") return from;
  if (schedule.mode === "at") {
    const at = schedule.at ? new Date(schedule.at) : null;
    return at && !Number.isNaN(at.getTime()) && at > from ? at : null;
  }
  if (!schedule.monthDay || !/^\d{2}-\d{2}$/.test(schedule.monthDay)) return null;
  const time = schedule.time && /^\d{2}:\d{2}$/.test(schedule.time) ? schedule.time : "10:00";
  const year = Number(warsawDay(from).slice(0, 4));
  for (const y of [year, year + 1]) {
    const at = warsawTime(`${y}-${schedule.monthDay}`, time);
    if (at > from) return at;
  }
  return null;
}

export async function enqueueRun(c: Pick<Campaign, "id">, at: Date, tx?: Tx) {
  await enqueue<CampaignRunJob>(
    QUEUES.campaignRun,
    { campaignId: c.id, scheduledFor: at.toISOString() },
    { ...(tx ? { tx } : {}), startAfter: at, singletonKey: `${c.id}:${at.toISOString()}` },
  );
}

/**
 * Spread sends for capacity (spec §7 step 4): at most `perDay` customers per
 * allowed day (quiet hours, no Sundays or holidays), evenly across the window,
 * so replies and bookings arrive at a pace the five bays can absorb.
 */
export function spreadTimes(n: number, perDay: number, from: Date, quiet: QuietHours): Date[] {
  const out: Date[] = [];
  const windows = new Map<number, { start: Date; end: Date }>();
  for (let i = 0; i < n; i++) {
    const day = Math.floor(i / perDay);
    if (!windows.has(day)) windows.set(day, allowedWindow(from, day, quiet));
    const w = windows.get(day)!;
    const slot = (w.end.getTime() - w.start.getTime()) / perDay;
    out.push(new Date(w.start.getTime() + Math.floor((i % perDay) * slot)));
  }
  return out;
}

/**
 * One run of a campaign: the audience is recomputed now, consent and caps are
 * applied, every customer gets one row (sent or skipped with the reason) and
 * the messages are queued spread over days.
 */
export async function runCampaign(campaignId: string, scheduledFor: string) {
  const quiet = await getSettings("quietHours");
  return db.transaction(async (tx) => {
    const [c] = await tx.select().from(campaigns).where(eq(campaigns.id, campaignId)).for("update").limit(1);
    if (!c || c.status !== "scheduled" || c.nextRunAt?.toISOString() !== scheduledFor) return { outcome: "skipped" as const };
    const run = c.runs + 1;
    const startedAt = now();
    await tx.update(campaigns).set({ status: "sending", runs: run, lastRunAt: startedAt }).where(eq(campaigns.id, c.id));
    const event = c.extras.eventId ? (await tx.select().from(events).where(eq(events.id, c.extras.eventId)).limit(1))[0] ?? null : null;

    let members = await matchAudience(c.filter);
    if (event?.vipOnly) members = members.filter((m) => m.vip);
    const elig = await eligibility(members, c.channels, c.deliveryMode, { excludeCampaignId: c.id });
    const recipients = elig.filter((e) => e.channels.length > 0).sort((a, b) => Number(b.member.vip) - Number(a.member.vip));
    // VIP early access: everyone else is invited when it ends.
    const early = event?.vipEarlyAccessUntil && event.vipEarlyAccessUntil > startedAt ? event.vipEarlyAccessUntil : null;
    const vips = recipients.filter((e) => !early || e.member.vip);
    const rest = early ? recipients.filter((e) => !e.member.vip) : [];
    const times = [...spreadTimes(vips.length, c.dailyLimit, startedAt, quiet), ...spreadTimes(rest.length, c.dailyLimit, early ?? startedAt, quiet)];
    const ordered = [...vips, ...rest];

    let messages = 0;
    for (const [i, e] of ordered.entries()) {
      const vehicle = await firstMatchingCar(e.member.id, c.filter);
      for (const [j, channel] of e.channels.entries()) {
        const messageId = crypto.randomUUID();
        const r = await renderCampaignMessage(tx, { campaign: c, event, recipient: { id: e.member.id, firstName: e.member.firstName, vehicle }, channel, messageId });
        const to = channel === "sms" ? e.member.phone! : channel === "email" ? e.member.email! : "push";
        await queueMessage(
          {
            id: messageId,
            userId: e.member.id,
            channel,
            to,
            templateKey: `campaign_${c.type}`,
            vars: {},
            composed: { body: r.body, subject: r.subject, html: r.html, kind: "marketing" },
            senderType: "campaign",
            senderId: c.createdBy,
            campaignId: c.id,
            sendAfter: times[i],
            inInbox: j === 0,
            url: r.url,
          },
          tx,
        );
        await tx.insert(campaignRecipients).values({ campaignId: c.id, run, customerId: e.member.id, channel, outboundMessageId: messageId, sendAfter: times[i] });
        messages++;
      }
    }
    const skippedRows = elig.filter((e) => e.skippedReason);
    if (skippedRows.length) {
      await tx.insert(campaignRecipients).values(skippedRows.map((e) => ({ campaignId: c.id, run, customerId: e.member.id, skippedReason: e.skippedReason })));
    }
    const skipped: Record<string, number> = {};
    for (const e of skippedRows) skipped[e.skippedReason!] = (skipped[e.skippedReason!] ?? 0) + 1;
    const days = times.length ? new Set(times.map((t) => warsawDay(t))).size : 0;
    await tx
      .update(campaigns)
      .set({ stats: { ...c.stats, matched: elig.length, recipients: ordered.length, skipped, days }, nextRunAt: null })
      .where(eq(campaigns.id, c.id));
    if (messages === 0) await finishRun(tx, c);
    return { outcome: "done" as const, recipients: ordered.length, messages, skipped, days };
  });
}

/** After the last send of a run: done, or — for yearly campaigns — scheduled again. */
async function finishRun(tx: Tx, c: Campaign) {
  if (c.schedule.mode === "yearly") {
    const next = nextRunFor(c.schedule, new Date(now().getTime() + 60_000));
    if (next) {
      await tx.update(campaigns).set({ status: "scheduled", nextRunAt: next }).where(eq(campaigns.id, c.id));
      await enqueueRun(c, next, tx);
      return;
    }
  }
  await tx.update(campaigns).set({ status: "sent" }).where(eq(campaigns.id, c.id));
}

/**
 * Called after each campaign message is delivered, fails or is withdrawn
 * (opt-out, anonymisation): with nothing left queued, the run is finished.
 * True when it finished the run.
 */
export async function refreshCampaignStatus(campaignId: string) {
  return db.transaction(async (tx) => {
    const [c] = await tx.select().from(campaigns).where(eq(campaigns.id, campaignId)).for("update").limit(1);
    if (!c || c.status !== "sending") return false;
    const [{ n }] = await tx
      .select({ n: count() })
      .from(outboundMessages)
      .where(and(eq(outboundMessages.campaignId, campaignId), eq(outboundMessages.status, "queued")));
    if (n > 0) return false;
    await finishRun(tx, c);
    return true;
  });
}

/** Scheduled campaigns whose time has passed get their run job (a no-op when it is still waiting). */
export async function enqueueDueCampaigns() {
  const due = await db
    .select()
    .from(campaigns)
    .where(and(eq(campaigns.status, "scheduled"), lte(campaigns.nextRunAt, now())));
  for (const c of due) await enqueueRun(c, c.nextRunAt!);
  return due.length;
}

/**
 * Safety net in the daily run: a run job that failed its retries is queued
 * again, and a campaign left "sending" with nothing queued — its last sends
 * withdrawn without a delivery attempt — is finished (a yearly one is
 * scheduled for next year).
 */
export async function campaignSafetyNet() {
  const enqueued = await enqueueDueCampaigns();
  const sending = await db.select({ id: campaigns.id }).from(campaigns).where(eq(campaigns.status, "sending"));
  let finished = 0;
  for (const c of sending) if (await refreshCampaignStatus(c.id)) finished++;
  return { campaignsRequeued: enqueued, campaignsFinished: finished };
}
