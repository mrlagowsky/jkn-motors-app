import { and, eq } from "drizzle-orm";
import { composeCampaignSms, fillCampaignText } from "@/lib/campaign";
import { vehicleLabel } from "@/lib/vehicle";
import { mediaUrlMac } from "../auth/crypto";
import { now } from "../clock";
import type { Tx } from "../db/client";
import { mediaAssets, type CampaignContent, type EmailBlock, type ShortLinkScope, campaigns, events, vehicles } from "../db/schema";
import { env } from "../env";
import { signMediaPath } from "../media/service";
import { emailFrame, emailParts, esc } from "../messaging/email-html";
import { footerLines } from "../messaging/outbound";
import { createShortLink } from "../notify/short-links";
import { getSettings } from "../settings/service";

type Campaign = typeof campaigns.$inferSelect;
type Event = typeof events.$inferSelect;
type Vehicle = typeof vehicles.$inferSelect;

const base = () => env().APP_URL.replace(/\/$/, "");

/** "sobota 14.06.2027, 10:00" in Warsaw time. */
export function eventDateLabel(at: Date): string {
  const day = new Intl.DateTimeFormat("pl-PL", { timeZone: "Europe/Warsaw", weekday: "long", day: "2-digit", month: "2-digit", year: "numeric" }).format(at);
  const time = new Intl.DateTimeFormat("pl-PL", { timeZone: "Europe/Warsaw", hour: "2-digit", minute: "2-digit" }).format(at);
  return `${day}, ${time}`;
}

/** Where the main link of a campaign leads (spec §7). */
export function mainTarget(c: Pick<Campaign, "id" | "type" | "extras">): { path: string; scope: ShortLinkScope } {
  if (c.type === "event" && c.extras.eventId) return { path: `/wydarzenia/${c.extras.eventId}`, scope: { type: "event", eventId: c.extras.eventId } };
  if (c.type === "seasonal" || c.type === "offer") return { path: `/umow?kampania=${c.id}`, scope: { type: "campaign", campaignId: c.id } };
  return { path: `/kampania/${c.id}`, scope: { type: "campaign", campaignId: c.id } };
}

/** Long-lived signed image URL for e-mails (they are opened weeks later). */
function publicImageUrl(assetId: string, file: string) {
  const exp = Math.floor(now().getTime() / 1000) + 400 * 86_400;
  return `${base()}${signMediaPath(assetId, file, exp)}`;
}

export function openPixelUrl(messageId: string) {
  return `${base()}/api/o/${messageId}?s=${mediaUrlMac(`open:${messageId}`)}`;
}

export type Recipient = { id: string; firstName: string; vehicle: Vehicle | null };
export type Rendered = { body: string; subject: string | null; html: string | null; url: string };

/**
 * Render one campaign message for one customer and channel. Test sends
 * (to the admin) use plain links instead of the customer's short links.
 */
export async function renderCampaignMessage(
  tx: Tx,
  input: { campaign: Campaign; event: Event | null; recipient: Recipient; channel: "sms" | "email" | "push"; messageId: string; test?: boolean },
): Promise<Rendered> {
  const { campaign, event, recipient, channel } = input;
  const target = mainTarget(campaign);
  const link = async (path: string, scope: ShortLinkScope) =>
    input.test
      ? `${base()}${path}`
      : (await createShortLink(tx, { customerId: recipient.id, target: path, scope, createdBy: campaign.createdBy, campaignId: campaign.id })).url;
  const vars = {
    imię: recipient.firstName,
    pojazd: recipient.vehicle ? vehicleLabel(recipient.vehicle) : "Twoje auto",
    data_wydarzenia: event ? eventDateLabel(event.startsAt) : null,
  };
  const content: CampaignContent = campaign.content;

  if (channel === "push") {
    const p = content.push ?? { title: campaign.name, body: "" };
    return { subject: fillCampaignText(p.title, vars), body: fillCampaignText(p.body, vars), html: null, url: target.path };
  }

  const main = await link(target.path, target.scope);
  // The short link's page handles the opt-out itself; the target (consents in
  // the account) is only where a test send's plain link leads.
  const optOut = await link("/konto", { type: "optout", channel });
  if (channel === "sms") {
    return { subject: null, body: composeCampaignSms(content.sms?.text ?? "", vars, { link: main, optOut }, content.sms?.transliterate), html: null, url: target.path };
  }

  // E-mail: blocks inside the fixed branded frame, plus a plain-text version.
  const email = content.email ?? { subject: campaign.name, blocks: [] };
  const business = await getSettings("business", tx);
  const rows: string[] = [];
  const text: string[] = [];
  for (const block of email.blocks) {
    const rendered = await renderBlock(tx, block, { campaign, recipient, vars, main, phone: business.phone });
    if (rendered) {
      rows.push(rendered.html);
      if (rendered.text) text.push(rendered.text);
    }
  }
  const reason = "Ta wiadomość trafia do Ciebie, bo zgadzasz się na informacje o ofertach i wydarzeniach JKN Motors.";
  const footer = [...(await footerLines(tx)).map(esc), esc(reason), `<a href="${esc(optOut)}" style="color:#555555">Wypisz się z wiadomości marketingowych</a>`].join("<br>");
  const subject = fillCampaignText(email.subject, vars);
  const html = emailFrame({
    subject,
    preheader: email.preheader ? fillCampaignText(email.preheader, vars) : null,
    rows: rows.join(""),
    footerHtml: footer,
    trailer: input.test ? "" : `<img src="${esc(openPixelUrl(input.messageId))}" width="1" height="1" alt="" style="display:block;border:0">`,
  });
  text.push(`${reason}\nRezygnacja: ${optOut}`);
  return { subject, body: text.join("\n\n"), html, url: target.path };
}

async function renderBlock(
  tx: Tx,
  block: EmailBlock,
  ctx: { campaign: Campaign; recipient: Recipient; vars: Record<string, string | null>; main: string; phone: string | null },
): Promise<{ html: string; text?: string } | null> {
  switch (block.type) {
    case "heading": {
      const t = fillCampaignText(block.text, ctx.vars);
      return { html: emailParts.heading(t), text: t.toUpperCase() };
    }
    case "text": {
      const t = fillCampaignText(block.text, ctx.vars);
      return { html: emailParts.paragraph(t), text: t };
    }
    case "divider":
      return { html: emailParts.divider() };
    case "button": {
      const url =
        block.action === "call"
          ? ctx.phone
            ? `tel:${ctx.phone}`
            : null
          : block.action === "link"
            ? /^https:\/\//.test(block.url ?? "")
              ? block.url!
              : null
            : ctx.main;
      if (!url) return null;
      return { html: emailParts.button(block.label, url), text: `${block.label}: ${url}` };
    }
    case "image": {
      // R8: only campaign uploads or photos cleared for marketing with plates covered.
      const [asset] = await tx.select().from(mediaAssets).where(and(eq(mediaAssets.id, block.assetId), eq(mediaAssets.status, "ready"))).limit(1);
      if (!asset || asset.type !== "photo") return null;
      const allowed = asset.campaignId === ctx.campaign.id || (asset.marketingOk && asset.platesBlurred);
      if (!allowed || !asset.variants.display) return null;
      return { html: emailParts.image(publicImageUrl(asset.id, asset.variants.display), block.alt ?? "") };
    }
    case "car_photo": {
      // The customer's own car, as they see it in the app.
      const coverId = ctx.recipient.vehicle?.coverPhotoId;
      if (!coverId) return null;
      const [asset] = await tx.select().from(mediaAssets).where(and(eq(mediaAssets.id, coverId), eq(mediaAssets.status, "ready"), eq(mediaAssets.visibleToCustomer, true))).limit(1);
      if (!asset?.variants.display) return null;
      return { html: emailParts.image(publicImageUrl(asset.id, asset.variants.display), String(ctx.vars.pojazd ?? "")) };
    }
  }
}
