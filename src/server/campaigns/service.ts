import { createHash } from "node:crypto";
import { and, count, desc, eq, gte, inArray, isNotNull, or, sql, sum } from "drizzle-orm";
import { composeCampaignSms, PUSH_BODY_MAX, PUSH_TITLE_MAX, toneIssues } from "@/lib/campaign";
import { addDaysToDay, warsawDay, warsawTime } from "@/lib/calendar";
import { smsInfo } from "@/lib/sms";
import { recordAudit } from "../audit/log";
import { assertAdmin, assertRecentMfa, auditContext, type Actor } from "../authz/actor";
import { now } from "../clock";
import { db, type Tx } from "../db/client";
import {
  campaignRecipients,
  campaigns,
  consents,
  customerRequests,
  eventRsvps,
  events,
  mediaAssets,
  outboundMessages,
  pushSubscriptions,
  segments,
  shortLinks,
  users,
  visits,
  type AudienceFilter,
  type CampaignContent,
  type CampaignExtras,
  type CampaignSchedule,
} from "../db/schema";
import { env } from "../env";
import { DomainError, validationError, type FieldIssue } from "../errors";
import { enqueue } from "../jobs/boss";
import { QUEUES } from "../jobs/queues";
import { mediaViews } from "../media/service";
import { queueMessage } from "../messaging/outbound";
import { getSettings } from "../settings/service";
import { eligibility, matchAudience, summarise, type AudienceSummary } from "./audience";
import { eventDateLabel, renderCampaignMessage } from "./render";
import { enqueueRun, nextRunFor, spreadTimes } from "./send";

/**
 * Campaign creator (spec §7): type → audience → message → schedule → review.
 * Admin only; a test send of the current content is required before
 * scheduling; "Wyślij" asks for 2FA again.
 */

type Campaign = typeof campaigns.$inferSelect;
export type CampaignType = Campaign["type"];
export const CAMPAIGN_TYPES: CampaignType[] = ["seasonal", "offer", "event", "news", "showcase"];

const UUID = /^[0-9a-f-]{36}$/i;

async function load(id: string) {
  if (!UUID.test(id)) throw new DomainError("not_found");
  const [c] = await db.select().from(campaigns).where(eq(campaigns.id, id)).limit(1);
  if (!c) throw new DomainError("not_found");
  return c;
}

export async function listCampaigns(actor: Actor) {
  assertAdmin(actor);
  return db.select().from(campaigns).orderBy(desc(campaigns.updatedAt));
}

export async function getCampaign(actor: Actor, id: string) {
  assertAdmin(actor);
  const c = await load(id);
  const event = c.extras.eventId ? (await db.select().from(events).where(eq(events.id, c.extras.eventId)).limit(1))[0] ?? null : null;
  return { campaign: c, event };
}

function defaultContent(type: CampaignType): CampaignContent {
  const cta = type === "event" ? "Potwierdź udział" : type === "seasonal" || type === "offer" ? "Umów wizytę" : "Zobacz";
  return {
    sms: { text: "" },
    email: {
      subject: "",
      preheader: "",
      blocks: [
        { type: "heading", text: "" },
        { type: "text", text: "Cześć {imię}," },
        { type: "button", label: cta, action: type === "event" ? "rsvp" : type === "seasonal" || type === "offer" ? "book" : "link" },
      ],
    },
    push: { title: "", body: "" },
  };
}

export async function createCampaign(actor: Actor, input: { name: string; type: CampaignType }) {
  assertAdmin(actor);
  const name = input.name.trim();
  if (!name) throw validationError([{ field: "name", code: "required" }]);
  if (!CAMPAIGN_TYPES.includes(input.type)) throw validationError([{ field: "type", code: "invalid" }]);
  const caps = await getSettings("caps");
  return db.transaction(async (tx) => {
    let eventId: string | null = null;
    if (input.type === "event") {
      const business = await getSettings("business", tx);
      const [e] = await tx
        .insert(events)
        .values({
          title: name,
          startsAt: warsawTime(addDaysToDay(warsawDay(now()), 30), "10:00"),
          place: `${business.address.street}, ${business.address.locality}`,
          createdBy: actor.user.id,
        })
        .returning();
      eventId = e.id;
    }
    const [c] = await tx
      .insert(campaigns)
      .values({
        name,
        type: input.type,
        channels: ["sms", "email"],
        content: defaultContent(input.type),
        extras: eventId ? { eventId } : {},
        dailyLimit: caps.campaignDailyLimit,
        createdBy: actor.user.id,
      })
      .returning();
    if (eventId) await tx.update(events).set({ campaignId: c.id }).where(eq(events.id, eventId));
    await recordAudit(tx, auditContext(actor), { entity: "campaign", entityId: c.id, action: "create", after: { name, type: input.type } });
    return c;
  });
}

export type CampaignPatch = {
  name?: string;
  filter?: AudienceFilter;
  segmentId?: string | null;
  channels?: ("sms" | "email" | "push")[];
  deliveryMode?: "one_channel" | "all_channels";
  content?: CampaignContent;
  extras?: CampaignExtras;
  schedule?: CampaignSchedule;
  dailyLimit?: number;
};

/** Drafts autosave (spec §7); only drafts can change. */
export async function saveCampaignDraft(actor: Actor, id: string, patch: CampaignPatch) {
  assertAdmin(actor);
  const issues: FieldIssue[] = [];
  if (patch.name !== undefined && !patch.name.trim()) issues.push({ field: "name", code: "required" });
  if (patch.channels && patch.channels.some((c) => !["sms", "email", "push"].includes(c))) issues.push({ field: "channels", code: "invalid" });
  if (patch.dailyLimit !== undefined && (!Number.isInteger(patch.dailyLimit) || patch.dailyLimit < 1 || patch.dailyLimit > 1000)) issues.push({ field: "dailyLimit", code: "invalid" });
  if (issues.length) throw validationError(issues);
  await db.transaction(async (tx) => {
    const [before] = await tx.select().from(campaigns).where(eq(campaigns.id, id)).for("update").limit(1);
    if (!before) throw new DomainError("not_found");
    if (before.status !== "draft") throw new DomainError("invalid_state");
    const next = {
      ...(patch.name !== undefined ? { name: patch.name.trim() } : {}),
      ...(patch.filter !== undefined ? { filter: patch.filter } : {}),
      ...(patch.segmentId !== undefined ? { segmentId: patch.segmentId } : {}),
      ...(patch.channels !== undefined ? { channels: patch.channels } : {}),
      ...(patch.deliveryMode !== undefined ? { deliveryMode: patch.deliveryMode } : {}),
      ...(patch.content !== undefined ? { content: patch.content } : {}),
      ...(patch.extras !== undefined ? { extras: { ...patch.extras, eventId: before.extras.eventId ?? null } } : {}),
      ...(patch.schedule !== undefined ? { schedule: patch.schedule } : {}),
      ...(patch.dailyLimit !== undefined ? { dailyLimit: patch.dailyLimit } : {}),
    };
    await tx.update(campaigns).set(next).where(eq(campaigns.id, id));
  });
}

/** The content a test send covered: any change requires a new test. */
export function contentHash(c: Pick<Campaign, "channels" | "content" | "extras" | "deliveryMode">) {
  return createHash("sha256").update(JSON.stringify({ ch: [...c.channels].sort(), c: c.content, e: c.extras, m: c.deliveryMode })).digest("hex");
}

export type CampaignPreview = AudienceSummary & { estimatedCostGrosze: number | null; smsParts: number; tone: string[]; issues: string[] };

/** Names for the manual "+ / −" lists of an audience: the editor shows people, not ids. */
export async function audienceNames(actor: Actor, ids: string[]): Promise<Record<string, string>> {
  assertAdmin(actor);
  const list = [...new Set(ids.filter((id) => UUID.test(id)))];
  if (list.length === 0) return {};
  const rows = await db
    .select({ id: users.id, firstName: users.firstName, lastName: users.lastName })
    .from(users)
    .where(and(inArray(users.id, list), eq(users.role, "customer")));
  return Object.fromEntries(rows.map((r) => [r.id, `${r.firstName} ${r.lastName}`.trim()]));
}

/** Live count while the audience is being edited (not yet saved). */
export async function previewAudience(actor: Actor, id: string, override: { filter: AudienceFilter; channels?: Campaign["channels"]; deliveryMode?: Campaign["deliveryMode"] }) {
  assertAdmin(actor);
  const c = await load(id);
  return previewOf({ ...c, filter: override.filter, channels: override.channels ?? c.channels, deliveryMode: override.deliveryMode ?? c.deliveryMode });
}

/** Live count, skips by reason, sample names, SMS cost and content checks (spec §7 steps 2, 3, 5). */
export async function previewCampaign(actor: Actor, id: string): Promise<CampaignPreview> {
  assertAdmin(actor);
  return previewOf(await load(id));
}

async function previewOf(c: Campaign): Promise<CampaignPreview> {
  const members = await matchAudience(c.filter);
  const elig = await eligibility(members, c.channels, c.deliveryMode, { excludeCampaignId: c.id });
  const summary = summarise(elig);
  const sms = await getSettings("sms");
  const sampleLink = `${env().APP_URL.replace(/\/$/, "")}/s/${"x".repeat(22)}`;
  const event = c.extras.eventId ? (await db.select({ startsAt: events.startsAt }).from(events).where(eq(events.id, c.extras.eventId)).limit(1))[0] : undefined;
  const eventDate = event ? eventDateLabel(event.startsAt) : "sobota 14.06.2027, 10:00";
  let parts = 0;
  let maxParts = 0;
  for (const e of elig) {
    if (!e.channels.includes("sms")) continue;
    const body = composeCampaignSms(c.content.sms?.text ?? "", { imię: e.member.firstName, pojazd: "Porsche 911", data_wydarzenia: eventDate }, { link: sampleLink, optOut: sampleLink }, c.content.sms?.transliterate);
    const p = smsInfo(body).parts;
    parts += p;
    maxParts = Math.max(maxParts, p);
  }
  return {
    ...summary,
    smsParts: maxParts,
    estimatedCostGrosze: sms.pricePerPartGrosze == null ? null : parts * sms.pricePerPartGrosze,
    tone: toneIssues(c.content.sms?.text, c.content.email?.subject, ...(c.content.email?.blocks ?? []).map((b) => ("text" in b ? b.text : null)), c.content.push?.title, c.content.push?.body),
    issues: contentIssues(c),
  };
}

/** Missing or too long content for the selected channels. */
export function contentIssues(c: Pick<Campaign, "channels" | "content" | "type" | "extras">): string[] {
  const out: string[] = [];
  if (c.channels.length === 0) out.push("no_channels");
  if (c.channels.includes("sms") && !c.content.sms?.text.trim()) out.push("sms_text");
  if (c.channels.includes("email")) {
    if (!c.content.email?.subject.trim()) out.push("email_subject");
    if (!c.content.email?.blocks.some((b) => (b.type === "text" || b.type === "heading") && b.text.trim())) out.push("email_body");
  }
  if (c.channels.includes("push")) {
    const p = c.content.push;
    if (!p?.title.trim() || !p.body.trim()) out.push("push_text");
    if ((p?.title.length ?? 0) > PUSH_TITLE_MAX || (p?.body.length ?? 0) > PUSH_BODY_MAX) out.push("push_too_long");
  }
  return out;
}

/** E-mail preview with the admin as sample recipient (phone and desktop widths in the editor). */
export async function previewEmail(actor: Actor, id: string, content: CampaignContent) {
  assertAdmin(actor);
  const c = await load(id);
  const event = c.extras.eventId ? (await db.select().from(events).where(eq(events.id, c.extras.eventId)).limit(1))[0] ?? null : null;
  return db.transaction(async (tx) => {
    const r = await renderCampaignMessage(tx, {
      campaign: { ...c, content },
      event,
      recipient: { id: actor.user.id, firstName: actor.user.firstName, vehicle: null },
      channel: "email",
      messageId: crypto.randomUUID(),
      test: true,
    });
    return r.html ?? "";
  });
}

/** Images an e-mail may use (R8): uploaded for this campaign, or cleared for marketing with plates covered. */
export async function campaignImages(actor: Actor, id: string) {
  assertAdmin(actor);
  const rows = await db
    .select()
    .from(mediaAssets)
    .where(
      and(
        eq(mediaAssets.type, "photo"),
        eq(mediaAssets.status, "ready"),
        or(eq(mediaAssets.campaignId, id), and(eq(mediaAssets.marketingOk, true), eq(mediaAssets.platesBlurred, true))),
      ),
    )
    .orderBy(desc(mediaAssets.createdAt))
    .limit(60);
  const views = await mediaViews(rows);
  return views.map((v) => ({ id: v.id, url: v.thumbUrl ?? v.displayUrl, caption: v.caption }));
}

/** Test send to the admin's own phone, e-mail and devices (spec §7: required before scheduling). */
export async function testSendCampaign(actor: Actor, id: string) {
  assertAdmin(actor);
  const c = await load(id);
  const issues = contentIssues(c);
  if (issues.length) throw validationError(issues.map((i) => ({ field: "content", code: `campaign_${i}` })));
  const [me] = await db.select().from(users).where(eq(users.id, actor.user.id)).limit(1);
  const [{ n: subs }] = await db.select({ n: count() }).from(pushSubscriptions).where(eq(pushSubscriptions.userId, me.id));
  const event = c.extras.eventId ? (await db.select().from(events).where(eq(events.id, c.extras.eventId)).limit(1))[0] ?? null : null;
  const sent: string[] = [];
  await db.transaction(async (tx) => {
    for (const channel of c.channels) {
      const to = channel === "sms" ? me.phone : channel === "email" ? me.email : subs > 0 ? "push" : null;
      if (!to) continue;
      const messageId = crypto.randomUUID();
      const r = await renderCampaignMessage(tx, { campaign: c, event, recipient: { id: me.id, firstName: me.firstName, vehicle: null }, channel, messageId, test: true });
      await queueMessage(
        {
          id: messageId,
          userId: me.id,
          channel,
          to,
          templateKey: "campaign_test",
          vars: {},
          composed: { body: r.body, subject: r.subject ? `[TEST] ${r.subject}` : null, html: r.html, kind: "operational" },
          senderType: "employee",
          senderId: me.id,
          inInbox: false,
          url: r.url,
        },
        tx,
      );
      sent.push(channel);
    }
    if (sent.length === 0) throw validationError([{ field: "test", code: "campaign_no_test_contact" }]);
    await tx.update(campaigns).set({ testSentAt: now(), testHash: contentHash(c) }).where(eq(campaigns.id, id));
    await recordAudit(tx, auditContext(actor), { entity: "campaign", entityId: id, action: "test_send", after: { channels: sent } });
  });
  return sent;
}

/** "Wyślij" (spec §7 step 5): 2FA again, test send of this exact content, then scheduled. */
export async function scheduleCampaign(actor: Actor, id: string) {
  assertAdmin(actor);
  const { stepUpMinutes } = await getSettings("auth");
  assertRecentMfa(actor, stepUpMinutes);
  await db.transaction(async (tx) => {
    const [c] = await tx.select().from(campaigns).where(eq(campaigns.id, id)).for("update").limit(1);
    if (!c) throw new DomainError("not_found");
    if (c.status !== "draft") throw new DomainError("invalid_state");
    const issues = contentIssues(c);
    if (issues.length) throw validationError(issues.map((i) => ({ field: "content", code: `campaign_${i}` })));
    if (!c.testSentAt || c.testHash !== contentHash(c)) throw new DomainError("test_send_required");
    const at = nextRunFor(c.schedule, now());
    if (!at) throw validationError([{ field: "schedule", code: "invalid_date" }]);
    await tx.update(campaigns).set({ status: "scheduled", nextRunAt: at }).where(eq(campaigns.id, id));
    await enqueueRun(c, at, tx);
    await recordAudit(tx, auditContext(actor), { entity: "campaign", entityId: id, action: "schedule", after: { at: at.toISOString(), schedule: c.schedule } });
  });
}

/** Withdraw sends not yet out (pause or cancel). */
async function cancelQueued(tx: Tx, campaignId: string, reason: string) {
  await tx
    .update(outboundMessages)
    .set({ status: "cancelled", error: reason })
    .where(and(eq(outboundMessages.campaignId, campaignId), eq(outboundMessages.status, "queued")));
}

/** Sending campaigns can be paused (spec §7). */
export async function pauseCampaign(actor: Actor, id: string) {
  assertAdmin(actor);
  await db.transaction(async (tx) => {
    const [c] = await tx.select().from(campaigns).where(eq(campaigns.id, id)).for("update").limit(1);
    if (!c) throw new DomainError("not_found");
    if (c.status !== "sending") throw new DomainError("invalid_state");
    await cancelQueued(tx, id, "paused");
    await tx.update(campaigns).set({ status: "paused" }).where(eq(campaigns.id, id));
    await recordAudit(tx, auditContext(actor), { entity: "campaign", entityId: id, action: "pause" });
  });
}

/** Resume: the paused sends go out again, re-spread from now, re-checking consent at delivery. */
export async function resumeCampaign(actor: Actor, id: string) {
  assertAdmin(actor);
  const quiet = await getSettings("quietHours");
  await db.transaction(async (tx) => {
    const [c] = await tx.select().from(campaigns).where(eq(campaigns.id, id)).for("update").limit(1);
    if (!c) throw new DomainError("not_found");
    if (c.status !== "paused") throw new DomainError("invalid_state");
    const paused = await tx
      .select({ id: outboundMessages.id, userId: outboundMessages.userId })
      .from(outboundMessages)
      .where(and(eq(outboundMessages.campaignId, id), eq(outboundMessages.status, "cancelled"), eq(outboundMessages.error, "paused")))
      .orderBy(outboundMessages.sendAfter);
    const customers = [...new Set(paused.map((p) => p.userId!))];
    const times = spreadTimes(customers.length, c.dailyLimit, now(), quiet);
    for (const m of paused) {
      const sendAfter = times[customers.indexOf(m.userId!)];
      await tx.update(outboundMessages).set({ status: "queued", error: null, sendAfter }).where(eq(outboundMessages.id, m.id));
      await enqueue(QUEUES.outboundSend, { outboundMessageId: m.id }, { tx, startAfter: sendAfter });
    }
    await tx.update(campaigns).set({ status: paused.length ? "sending" : "sent" }).where(eq(campaigns.id, id));
    await recordAudit(tx, auditContext(actor), { entity: "campaign", entityId: id, action: "resume", after: { messages: paused.length } });
  });
}

/** Scheduled (or paused) campaigns can be cancelled (spec §7). */
export async function cancelCampaign(actor: Actor, id: string) {
  assertAdmin(actor);
  await db.transaction(async (tx) => {
    const [c] = await tx.select().from(campaigns).where(eq(campaigns.id, id)).for("update").limit(1);
    if (!c) throw new DomainError("not_found");
    if (!["draft", "scheduled", "paused", "sending"].includes(c.status)) throw new DomainError("invalid_state");
    await cancelQueued(tx, id, "cancelled");
    await tx.update(campaigns).set({ status: "cancelled", nextRunAt: null }).where(eq(campaigns.id, id));
    await recordAudit(tx, auditContext(actor), { entity: "campaign", entityId: id, action: "cancel" });
  });
}

/** A copy as a new draft (e.g. next season's campaign). */
export async function duplicateCampaign(actor: Actor, id: string) {
  assertAdmin(actor);
  const c = await load(id);
  return db.transaction(async (tx) => {
    const [copy] = await tx
      .insert(campaigns)
      .values({
        name: `${c.name} (kopia)`,
        type: c.type,
        filter: c.filter,
        segmentId: c.segmentId,
        channels: c.channels,
        deliveryMode: c.deliveryMode,
        content: c.content,
        extras: c.type === "event" ? {} : c.extras,
        schedule: { mode: "now" },
        dailyLimit: c.dailyLimit,
        createdBy: actor.user.id,
      })
      .returning();
    await recordAudit(tx, auditContext(actor), { entity: "campaign", entityId: copy.id, action: "duplicate", after: { from: id } });
    return copy;
  });
}

// ---------------------------------------------------------------- results

/**
 * Per campaign (spec §7 "Results"): recipients, delivered, failed, e-mail
 * opens, clicks, RSVPs, appointment requests within 30 days, visits that
 * followed, opt-outs and actual SMS cost.
 */
export async function campaignResults(actor: Actor, id: string) {
  assertAdmin(actor);
  const c = await load(id);
  const [byStatus, byChannel, opens, clicks, skipped, cost] = await Promise.all([
    db.select({ status: outboundMessages.status, n: count() }).from(outboundMessages).where(eq(outboundMessages.campaignId, id)).groupBy(outboundMessages.status),
    db.select({ channel: outboundMessages.channel, n: count() }).from(outboundMessages).where(eq(outboundMessages.campaignId, id)).groupBy(outboundMessages.channel),
    db.select({ n: count() }).from(outboundMessages).where(and(eq(outboundMessages.campaignId, id), isNotNull(outboundMessages.openedAt))),
    db.select({ n: sum(shortLinks.clicks) }).from(shortLinks).where(and(eq(shortLinks.campaignId, id), sql`${shortLinks.scope}->>'type' <> 'optout'`)),
    db.select({ reason: campaignRecipients.skippedReason, n: count() }).from(campaignRecipients).where(and(eq(campaignRecipients.campaignId, id), isNotNull(campaignRecipients.skippedReason))).groupBy(campaignRecipients.skippedReason),
    db.select({ total: sum(outboundMessages.cost) }).from(outboundMessages).where(and(eq(outboundMessages.campaignId, id), eq(outboundMessages.channel, "sms"))),
  ]);
  const recipientIds = (
    await db
      .selectDistinct({ id: campaignRecipients.customerId })
      .from(campaignRecipients)
      .where(and(eq(campaignRecipients.campaignId, id), isNotNull(campaignRecipients.outboundMessageId)))
  ).map((r) => r.id);
  const since = c.lastRunAt ?? c.createdAt;
  const until = new Date(since.getTime() + 30 * 86_400_000);
  const [requests, followed, optOuts, rsvps] = await Promise.all([
    db
      .select({ n: count() })
      .from(customerRequests)
      .where(and(eq(customerRequests.source, "campaign"), eq(customerRequests.sourceId, id), gte(customerRequests.createdAt, since), sql`${customerRequests.createdAt} <= ${until}`)),
    recipientIds.length
      ? db
          .select({ n: sql<number>`count(distinct ${visits.customerId})::int` })
          .from(visits)
          .where(and(inArray(visits.customerId, recipientIds), gte(visits.checkedInAt, since), sql`${visits.checkedInAt} <= ${new Date(since.getTime() + 60 * 86_400_000)}`, eq(visits.isBackfill, false)))
      : Promise.resolve([{ n: 0 }]),
    recipientIds.length
      ? db
          .select({ n: sql<number>`count(distinct ${consents.userId})::int` })
          .from(consents)
          .where(and(inArray(consents.userId, recipientIds), eq(consents.method, "opt_out_link"), eq(consents.granted, false), gte(consents.at, since)))
      : Promise.resolve([{ n: 0 }]),
    c.extras.eventId
      ? db.select({ status: eventRsvps.status, n: count() }).from(eventRsvps).where(eq(eventRsvps.eventId, c.extras.eventId)).groupBy(eventRsvps.status)
      : Promise.resolve([] as { status: string; n: number }[]),
  ]);
  const status = Object.fromEntries(byStatus.map((s) => [s.status, s.n])) as Record<string, number>;
  return {
    recipients: recipientIds.length,
    messages: Object.values(status).reduce((a, b) => a + b, 0) - (status.cancelled ?? 0),
    byChannel: Object.fromEntries(byChannel.map((x) => [x.channel, x.n])) as Record<string, number>,
    queued: status.queued ?? 0,
    delivered: (status.sent ?? 0) + (status.delivered ?? 0),
    failed: status.failed ?? 0,
    cancelled: status.cancelled ?? 0,
    opens: opens[0]?.n ?? 0,
    clicks: Number(clicks[0]?.n ?? 0),
    skipped: Object.fromEntries(skipped.map((s) => [s.reason!, s.n])) as Record<string, number>,
    requests: requests[0]?.n ?? 0,
    visitsFollowed: Number(followed[0]?.n ?? 0),
    optOuts: Number(optOuts[0]?.n ?? 0),
    rsvps: Object.fromEntries(rsvps.map((r) => [r.status, r.n])) as Record<string, number>,
    smsCostGrosze: cost[0]?.total != null ? Number(cost[0].total) : null,
  };
}

// --------------------------------------------------------------- segments

export async function listSegments(actor: Actor) {
  assertAdmin(actor);
  return db.select().from(segments).orderBy(segments.name);
}

/** Save an audience as a reusable segment ("VIP", "Auta z USA"). */
export async function saveSegment(actor: Actor, name: string, filter: AudienceFilter) {
  assertAdmin(actor);
  if (!name.trim()) throw validationError([{ field: "segmentName", code: "required" }]);
  return db.transaction(async (tx) => {
    const [row] = await tx.insert(segments).values({ name: name.trim(), filter, createdBy: actor.user.id }).returning();
    await recordAudit(tx, auditContext(actor), { entity: "segment", entityId: row.id, action: "create", after: { name: row.name } });
    return row;
  });
}

export async function deleteSegment(actor: Actor, id: string) {
  assertAdmin(actor);
  await db.transaction(async (tx) => {
    await tx.delete(segments).where(eq(segments.id, id));
    await recordAudit(tx, auditContext(actor), { entity: "segment", entityId: id, action: "delete" });
  });
}
