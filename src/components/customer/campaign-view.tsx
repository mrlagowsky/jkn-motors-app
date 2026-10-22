/* eslint-disable @next/next/no-img-element -- signed private media URLs */
import type { Route } from "next";
import Link from "next/link";
import { inArray } from "drizzle-orm";
import { Eyebrow } from "@/components/brand/speed-lines";
import { buttonClass } from "@/components/ui/button-styles";
import { db } from "@/server/db/client";
import { mediaAssets, type campaigns } from "@/server/db/schema";
import { mediaViews } from "@/server/media/service";
import { getSettings } from "@/server/settings/service";

type Campaign = typeof campaigns.$inferSelect;

/**
 * A campaign as a page (the e-mail's blocks): opened from the message link.
 * Only images cleared for marketing (R8) or uploaded for the campaign show.
 */
export async function CampaignView({ campaign, signedIn }: { campaign: Campaign; signedIn: boolean }) {
  const email = campaign.content.email;
  const blocks = email?.blocks ?? [];
  const imageIds = blocks.flatMap((b) => (b.type === "image" ? [b.assetId] : []));
  const assets = imageIds.length ? await db.select().from(mediaAssets).where(inArray(mediaAssets.id, imageIds)) : [];
  const allowed = assets.filter((a) => a.campaignId === campaign.id || (a.marketingOk && a.platesBlurred));
  const views = new Map((await mediaViews(allowed)).map((v) => [v.id, v.displayUrl]));
  const business = await getSettings("business");
  const fill = (s: string) => s.replace(/\{imię\},?\s*/g, "").replace(/\{[^}]+\}/g, "");
  const ctaHref = (action: string, url?: string) =>
    action === "book" ? `/umow?kampania=${campaign.id}` : action === "rsvp" && campaign.extras.eventId ? `/wydarzenia/${campaign.extras.eventId}` : action === "call" && business.phone ? `tel:${business.phone}` : url ?? null;

  return (
    <article className="space-y-5">
      <Eyebrow>JKN Motors</Eyebrow>
      <h1 className="display text-[clamp(2rem,9vw,3rem)]">{email?.subject ? fill(email.subject) : campaign.name}</h1>
      {campaign.type === "offer" && (campaign.extras.validFrom || campaign.extras.validTo) && (
        <p className="font-semibold">
          {[campaign.extras.validFrom, campaign.extras.validTo].filter(Boolean).map((d) => d!.split("-").reverse().join(".")).join(" – ")}
        </p>
      )}
      {blocks.map((b, i) => {
        switch (b.type) {
          case "heading":
            return <h2 key={i} className="heading text-2xl">{fill(b.text)}</h2>;
          case "text":
            return <p key={i} className="whitespace-pre-line">{fill(b.text)}</p>;
          case "divider":
            return <span key={i} aria-hidden="true" className="speed-lines block" />;
          case "image": {
            const url = views.get(b.assetId);
            return url ? <img key={i} src={url} alt={b.alt ?? ""} className="w-full rounded-card" /> : null;
          }
          case "button": {
            const href = ctaHref(b.action, b.url);
            if (!href) return null;
            if (href.startsWith("/")) {
              return signedIn ? (
                <Link key={i} href={href as Route} className={buttonClass("primary", true)}>{b.label}</Link>
              ) : (
                <Link key={i} href={`/logowanie?next=${encodeURIComponent(href)}` as Route} className={buttonClass("primary", true)}>{b.label}</Link>
              );
            }
            return <a key={i} href={href} className={buttonClass("primary", true)}>{b.label}</a>;
          }
          default:
            return null;
        }
      })}
      {campaign.extras.terms && <p className="text-[13px] text-muted">{campaign.extras.terms}</p>}
    </article>
  );
}
