import { and, eq, inArray, ne } from "drizzle-orm";
import { smsCost, smsInfo } from "@/lib/sms";
import { refreshCampaignStatus } from "../campaigns/send";
import { now } from "../clock";
import { hasConsent, type ConsentType } from "../consents/service";
import { db } from "../db/client";
import { customerProfiles, outboundMessages, pushSubscriptions, users } from "../db/schema";
import { outboxEnabled } from "../env";
import { channelAllowed, MILEAGE_REQUEST_TEMPLATE, prefTypeForTemplate } from "../notify/prefs";
import { createShortLink } from "../notify/short-links";
import { STAFF_TEMPLATE_KEYS } from "../notify/staff";
import { getSettings } from "../settings/service";
import { channelLive } from "./channels";
import { renderEmailHtml } from "./email-html";
import { footerLines } from "./outbound";
import { emailProvider, maskRecipient, pushProvider, PushSubscriptionGone, smsProvider, Undeliverable } from "./providers";
import { SECRET_TEMPLATE_KEYS } from "./template-defaults";
import { hasTemplate, templateOff } from "./templates";

/** Matches the outbound queue's retryLimit (src/server/jobs/queues.ts). */
export const MAX_RETRIES = 3;

/** What a sign-in code or invite link is replaced with once the message is out. */
export const REDACTED_BODY = "[ukryto]";

export type DeliveryOutcome = "sent" | "skipped" | "retry" | "failed";

type Message = typeof outboundMessages.$inferSelect;

/**
 * Deliver one queued message. Idempotent: a message that is no longer
 * "queued" is skipped, so a duplicate job never sends twice.
 * Throws on a retryable failure so pg-boss retries with back-off.
 */
export async function deliverMessage(id: string, retryCount: number): Promise<DeliveryOutcome> {
  const [msg] = await db.select().from(outboundMessages).where(eq(outboundMessages.id, id)).limit(1);
  if (!msg || msg.status !== "queued") return "skipped";

  // Consent is checked again at send time: campaigns spread over days and reminders wait for quiet hours.
  const needed = consentNeeded(msg);
  if (needed && msg.userId && !(await hasConsent(msg.userId, needed))) {
    await db
      .update(outboundMessages)
      .set({ status: "cancelled", error: "consent_withdrawn" })
      .where(and(eq(outboundMessages.id, id), eq(outboundMessages.status, "queued")));
    if (msg.campaignId) await refreshCampaignStatus(msg.campaignId);
    return "skipped";
  }

  const outcome = await send(msg, retryCount);
  if (msg.campaignId && outcome !== "retry") await refreshCampaignStatus(msg.campaignId);
  return outcome;
}

function consentNeeded(msg: Message): ConsentType | null {
  if (msg.kind === "marketing") return msg.channel === "sms" ? "marketing_sms" : msg.channel === "email" ? "marketing_email" : "marketing_push";
  // The mileage question exists only to time service reminders: same consent, re-checked at send time.
  if (msg.templateKey?.startsWith("reminder_") || msg.templateKey === MILEAGE_REQUEST_TEMPLATE) return "service_reminders";
  return null;
}

async function send(msg: Message, retryCount: number): Promise<DeliveryOutcome> {
  const id = msg.id;
  try {
    // A live install without this channel's provider: nothing can go out, and
    // nothing may be recorded as sent (src/server/messaging/channels.ts).
    if (!channelLive(msg.channel)) throw new Undeliverable("provider_not_configured");
    const ref = { id, templateKey: msg.templateKey };
    let providerMessageId: string;
    let cost: number | null = null;
    if (msg.channel === "sms") {
      const sms = await getSettings("sms");
      ({ providerMessageId } = await smsProvider().send({ to: msg.to, body: msg.bodyRendered, senderName: sms.senderName, ref }));
      cost = smsCost(smsInfo(msg.bodyRendered), sms.pricePerPartGrosze);
    } else if (msg.channel === "email") {
      ({ providerMessageId } = await emailProvider().send({
        to: msg.to,
        subject: msg.subject ?? "JKN Motors",
        text: msg.bodyRendered,
        html: msg.htmlRendered,
        ref,
      }));
    } else {
      providerMessageId = await deliverPush(msg);
    }
    // Only flip queued → sent, never overwrite a concurrent outcome.
    await db
      .update(outboundMessages)
      .set({ status: "sent", providerMessageId, sentAt: now(), cost, error: null, attempts: msg.attempts + 1 })
      .where(and(eq(outboundMessages.id, id), eq(outboundMessages.status, "queued")));
    await redactSecrets(msg);
    return "sent";
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    const final = err instanceof Undeliverable || retryCount >= MAX_RETRIES;
    await db
      .update(outboundMessages)
      .set({ attempts: msg.attempts + 1, error, ...(final ? { status: "failed" as const } : {}) })
      .where(and(eq(outboundMessages.id, id), eq(outboundMessages.status, "queued")));
    // Never the text: it may hold a sign-in code or an invite link.
    console.warn(`[deliver] ${msg.channel} ${msg.templateKey ?? "-"} → ${maskRecipient(msg.to)}: ${error}${final ? "" : " (will retry)"}`);
    if (!final) throw err;
    await redactSecrets(msg);
    // A message that never left (no provider for its channel, no device) and
    // went by another channel instead is replaced by that copy, inbox
    // included: nothing for staff to follow up in Problemy.
    const replaced = err instanceof Undeliverable;
    const instead = await fallback(msg, replaced);
    if (instead && replaced) {
      await db.update(outboundMessages).set({ status: "cancelled" }).where(and(eq(outboundMessages.id, id), eq(outboundMessages.status, "failed")));
    }
    // An invite that reached nobody shows on "Do kontaktu" as bounced (spec §9).
    if (!instead && msg.templateKey === "account_invite" && msg.userId) {
      await db.update(customerProfiles).set({ inviteStatus: "bounced" }).where(eq(customerProfiles.userId, msg.userId));
    }
    return "failed";
  }
}

/**
 * Sign-in codes and activation or invite links stay in the database only
 * until the message is out (or finally fails): then the text is replaced,
 * so backups and logs never hold a working link (spec §2, A-22). The same
 * statement catches rows from before this rule, e.g. a database that ran as a
 * demo before going live. Development and demos keep them: the outbox and
 * `npm run demo:code` read them.
 */
async function redactSecrets(msg: Message) {
  if (!msg.templateKey || !SECRET_TEMPLATE_KEYS.has(msg.templateKey) || outboxEnabled()) return;
  await db
    .update(outboundMessages)
    .set({ bodyRendered: REDACTED_BODY, htmlRendered: null })
    .where(
      and(
        inArray(outboundMessages.templateKey, [...SECRET_TEMPLATE_KEYS]),
        ne(outboundMessages.status, "queued"),
        ne(outboundMessages.bodyRendered, REDACTED_BODY),
      ),
    );
}

/**
 * Push goes to every device the recipient subscribed. Gone subscriptions are
 * removed; the message fails only if no device accepted it, and at once when
 * no device is left (retrying can't help).
 */
async function deliverPush(msg: Message): Promise<string> {
  if (!msg.userId) throw new Undeliverable("push message without recipient");
  const subs = await db.select().from(pushSubscriptions).where(eq(pushSubscriptions.userId, msg.userId));
  if (subs.length === 0) throw new Undeliverable("no_push_device");
  const ids: string[] = [];
  let lastError: unknown = null;
  let gone = 0;
  for (const s of subs) {
    try {
      const { providerMessageId } = await pushProvider().send({
        subscription: { endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } },
        title: msg.subject ?? "JKN Motors",
        body: msg.bodyRendered,
        url: msg.url,
      });
      ids.push(providerMessageId);
      await db.update(pushSubscriptions).set({ lastUsedAt: now(), failedAt: null }).where(eq(pushSubscriptions.id, s.id));
    } catch (err) {
      lastError = err;
      if (err instanceof PushSubscriptionGone) {
        gone += 1;
        await db.delete(pushSubscriptions).where(eq(pushSubscriptions.id, s.id));
      } else await db.update(pushSubscriptions).set({ failedAt: now() }).where(eq(pushSubscriptions.id, s.id));
    }
  }
  if (ids.length > 0) return ids.join(",");
  if (gone === subs.length) throw new Undeliverable("no_push_device");
  throw lastError ?? new Error("push failed");
}

/**
 * Spec §6: an operational message that could not be delivered goes once
 * more by another channel — a failed SMS by e-mail; a failed push (no device
 * left, push not set up) by SMS, else e-mail. Not when the same message went
 * out on another channel too, when the customer switched that channel off,
 * or when an admin switched that version of the template off. A push falls
 * back only to channels the message exists in (SMS costs money); a failed
 * SMS, one-to-one texts included, may always go by e-mail. The copy stays out
 * of the inbox (the failed message is there), unless it `replaces` the
 * message. True when a copy went out.
 */
async function fallback(msg: Message, replaces: boolean): Promise<boolean> {
  if (msg.kind !== "operational" || !msg.userId || msg.channel === "email") return false;
  // A message for the team (a push to the office): it went by the channels the admin chose, or not at all.
  if (msg.templateKey && STAFF_TEMPLATE_KEYS.has(msg.templateKey)) return false;
  const [user] = await db
    .select({ email: users.email, phone: users.phone, status: users.status, prefs: customerProfiles.notificationPrefs })
    .from(users)
    .leftJoin(customerProfiles, eq(customerProfiles.userId, users.id))
    .where(eq(users.id, msg.userId))
    .limit(1);
  if (!user || user.status === "deactivated") return false;
  // Copies of this message on other channels are queued in the same transaction (same created_at).
  if (msg.templateKey) {
    const siblings = await db
      .select({ status: outboundMessages.status })
      .from(outboundMessages)
      .where(
        and(
          eq(outboundMessages.userId, msg.userId),
          eq(outboundMessages.templateKey, msg.templateKey),
          eq(outboundMessages.createdAt, msg.createdAt),
          ne(outboundMessages.id, msg.id),
        ),
      );
    if (siblings.some((s) => s.status === "queued" || s.status === "sent" || s.status === "delivered")) return false;
  }
  const prefType = prefTypeForTemplate(msg.templateKey);
  const order: ("sms" | "email")[] = msg.channel === "push" ? ["sms", "email"] : ["email"];
  // The mileage question goes only by the channels an admin enabled for it (Ustawienia → Pytanie o przebieg).
  const enabled = msg.templateKey === MILEAGE_REQUEST_TEMPLATE ? (await getSettings("mileageRequests")).channels : null;
  for (const channel of order) {
    const to = channel === "sms" ? user.phone : user.email;
    if (!to || !channelLive(channel) || !channelAllowed(user.prefs, prefType, channel)) continue;
    if (enabled && !enabled[channel]) continue;
    if (msg.templateKey) {
      const usable = msg.channel === "push" ? await hasTemplate(msg.templateKey, channel) : !(await templateOff(msg.templateKey, channel));
      if (!usable) continue;
    }
    return sendFallback(msg, channel, to, replaces && msg.inInbox);
  }
  return false;
}

/** Shorten a push text for an SMS; the link opens the whole message. */
function clip(text: string, max: number) {
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

async function sendFallback(msg: Message, channel: "sms" | "email", to: string, inInbox: boolean): Promise<boolean> {
  const ref = { id: msg.id, templateKey: msg.templateKey };
  try {
    // A push carries no link (it opens the app): the SMS or e-mail gets one to the same screen.
    const link =
      msg.channel === "push" && msg.userId
        ? (await createShortLink(db, { customerId: msg.userId, target: msg.url ?? "/garaz", scope: { type: "garage" } })).url
        : null;
    let subject: string | null = null;
    let body: string;
    let html: string | null = null;
    let cost: number | null = null;
    let smsParts: number | null = null;
    let providerMessageId: string;
    if (channel === "sms") {
      const title = msg.subject?.trim();
      const lead = title ? `${title}${/[.!?…]$/.test(title) ? "" : "."} ` : "";
      body = `JKN Motors: ${lead}${clip(msg.bodyRendered.trim(), 120)}${link ? ` ${link}` : ""}`;
      const sms = await getSettings("sms");
      ({ providerMessageId } = await smsProvider().send({ to, body, senderName: sms.senderName, ref }));
      const info = smsInfo(body);
      cost = smsCost(info, sms.pricePerPartGrosze);
      smsParts = info.parts;
    } else {
      subject = msg.channel === "push" && msg.subject ? msg.subject : "Wiadomość od JKN Motors";
      body = link ? `${msg.bodyRendered}\n\nSzczegóły: ${link}` : msg.bodyRendered;
      html = renderEmailHtml({ subject, text: body, footerLines: await footerLines(db) });
      ({ providerMessageId } = await emailProvider().send({ to, subject, text: body, html, ref }));
    }
    const secret = !!msg.templateKey && SECRET_TEMPLATE_KEYS.has(msg.templateKey) && !outboxEnabled();
    await db.insert(outboundMessages).values({
      userId: msg.userId,
      channel,
      kind: msg.kind,
      templateKey: msg.templateKey,
      senderType: msg.senderType,
      senderId: msg.senderId,
      to,
      subject,
      bodyRendered: secret ? REDACTED_BODY : body,
      htmlRendered: secret ? null : html,
      url: msg.url,
      inInbox,
      status: "sent",
      providerMessageId,
      smsParts,
      cost,
      sentAt: now(),
      attempts: 1,
    });
    return true;
  } catch (err) {
    console.error(`[deliver] ${channel} fallback failed → ${maskRecipient(to)}:`, err instanceof Error ? err.message : err);
    return false;
  }
}
