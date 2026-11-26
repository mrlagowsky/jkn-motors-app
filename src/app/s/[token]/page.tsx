import { and, desc, eq, inArray } from "drizzle-orm";
import type { Metadata, Route } from "next";
import { getTranslations } from "next-intl/server";
import { redirect } from "next/navigation";
import { Logo } from "@/components/brand/logo";
import { CampaignView } from "@/components/customer/campaign-view";
import { EventView } from "@/components/customer/event-view";
import { RsvpForm } from "@/components/customer/rsvp-form";
import { CustomerVisitView } from "@/components/customer/visit-view";
import { ActionForm } from "@/components/ui/action-form";
import { ButtonLink } from "@/components/ui/button";
import { Notice } from "@/components/ui/layout";
import { getActor } from "@/server/auth/next";
import { db } from "@/server/db/client";
import { campaigns, vehicles, visits } from "@/server/db/schema";
import { vehicleLabel } from "@/lib/vehicle";
import { eventForCustomer } from "@/server/events/service";
import { coverUrlFor } from "@/server/media/service";
import { findShortLink, openShortLink } from "@/server/notify/short-links";
import { vehicleAsSeenBy, visitViewForCustomer } from "@/server/visits/queries";
import { ACTIVE_STATUSES } from "@/server/visits/rules";
import { customerVisitPath } from "@/server/visits/service";
import { optOutAction, rsvpByTokenAction } from "./actions";
import { MileageLinkView } from "./mileage-link-view";

export async function generateMetadata({ params }: PageProps<"/s/[token]">): Promise<Metadata> {
  // findShortLink does not count a click; the page itself does.
  const link = await findShortLink((await params).token);
  const type = link?.scope.type;
  const title =
    type === "optout"
      ? (await getTranslations("optOut"))("title")
      : type === "event"
        ? (await getTranslations("events"))("eyebrow")
        : type === "campaign" || type === "garage"
          ? "JKN Motors"
          : type === "mileage"
            ? (await getTranslations("mileageRequest"))("title")
            : (await getTranslations("customerVisit"))("timeline");
  return { title, robots: { index: false } };
}

/**
 * Short link from an SMS or e-mail (spec §6, §7). The owner, signed in, goes
 * straight to the screen. Someone not signed in sees a read-only view of that
 * one item — a visit, a car's current visit, an event invitation (with RSVP)
 * or a campaign — and an invitation to sign in. Another signed-in customer
 * sees nothing of it (spec §15 scenario 5). Opt-out links always ask for one
 * tap, whoever opens them.
 */
export default async function ShortLinkPage({ params }: PageProps<"/s/[token]">) {
  const { token } = await params;
  const t = await getTranslations("customerVisit");
  const to = await getTranslations("optOut");
  const actor = await getActor();
  const link = await openShortLink(token);
  const optOut = link?.scope.type === "optout" ? link.scope : null;
  if (link && !optOut && actor?.user.id === link.customerId) redirect(link.target as Route);
  const otherCustomer = !!link && !optOut && actor?.user.role === "customer";

  let body: React.ReactNode = null;
  let note: string | null = otherCustomer ? t("otherAccount") : null;
  if (otherCustomer || !link) {
    // Nothing from another customer's link.
  } else if (optOut) {
    body = (
      <div className="space-y-4">
        <h1 className="display text-4xl">{to("title")}</h1>
        <p>{to(`lead_${optOut.channel}`)}</p>
        <ActionForm action={optOutAction} submitLabel={to("submit")} variant="primary">
          <input type="hidden" name="token" value={token} />
        </ActionForm>
        <p className="text-[15px] text-muted">{to("hint")}</p>
      </div>
    );
  } else if (link.scope.type === "visit") {
    const [row] = await db
      .select({ visit: visits, vehicle: vehicles })
      .from(visits)
      .innerJoin(vehicles, eq(vehicles.id, visits.vehicleId))
      .where(eq(visits.id, link.scope.visitId))
      .limit(1);
    // The link stays bound to the customer it was sent to.
    if (row && row.visit.customerId === link.customerId) {
      // A former owner's link: their visit, not the next owner's name or plate for the car.
      const view = await visitViewForCustomer(row.visit, vehicleAsSeenBy(row.vehicle, link.customerId), link.customerId, { withCosts: false });
      body = (
        <>
          <Notice tone="info">{t("readOnly")}</Notice>
          <CustomerVisitView view={view} signInNext={customerVisitPath(row.vehicle.id, row.visit.id)} />
        </>
      );
    }
  } else if (link.scope.type === "vehicle") {
    // A car link: the car's current visit, read-only; history needs signing in.
    const [car] = await db
      .select()
      .from(vehicles)
      .where(and(eq(vehicles.id, link.scope.vehicleId), eq(vehicles.currentOwnerId, link.customerId)))
      .limit(1);
    if (car) {
      const [current] = await db
        .select()
        .from(visits)
        .where(and(eq(visits.vehicleId, car.id), eq(visits.customerId, link.customerId), inArray(visits.status, ACTIVE_STATUSES), eq(visits.isBackfill, false)))
        .orderBy(desc(visits.checkedInAt))
        .limit(1);
      if (current) {
        const view = await visitViewForCustomer(current, car, link.customerId, { withCosts: false });
        body = (
          <>
            <Notice tone="info">{t("readOnly")}</Notice>
            <CustomerVisitView view={view} signInNext={customerVisitPath(car.id, current.id)} />
          </>
        );
      } else note = t("vehicleLink", { car: vehicleLabel(car) });
    }
  } else if (link.scope.type === "event") {
    // The invitation link answers for its customer, for this event only.
    const data = await eventForCustomer(link.scope.eventId, link.customerId).catch(() => null);
    if (data) {
      const photo = data.event.photoAssetId ? (await coverUrlFor([data.event.photoAssetId])).get(data.event.photoAssetId) ?? null : null;
      body = (
        <EventView
          data={{ ...data, cars: [] }}
          photoUrl={photo}
          rsvp={
            <RsvpForm
              action={rsvpByTokenAction}
              hidden={{ token }}
              plusOnesAllowed={data.event.plusOnesAllowed}
              cars={[]}
              current={data.myRsvp ? { status: data.myRsvp.status, guests: data.myRsvp.guests, vehicleId: null } : null}
            />
          }
        />
      );
    }
  } else if (link.scope.type === "campaign") {
    const [c] = await db.select().from(campaigns).where(eq(campaigns.id, link.scope.campaignId)).limit(1);
    if (c) body = <CampaignView campaign={c} signedIn={false} />;
  } else if (link.scope.type === "garage") {
    note = t("garageLink");
  } else if (link.scope.type === "mileage") {
    // The mileage question: a form per car, without signing in (F8).
    body = await MileageLinkView({ link, token });
  }

  return (
    <div className="min-h-dvh">
      <header className="mx-auto max-w-3xl px-4 pt-6 pb-2">
        <Logo variant="compact" width={110} className="mx-auto" />
      </header>
      <main id="main" className="mx-auto max-w-3xl space-y-6 px-4 pt-4 pb-16">
        {body ?? (note ? <Notice tone={otherCustomer ? "warning" : "info"}>{note}</Notice> : <Notice tone="warning">{t("linkInvalid")}</Notice>)}
        {!optOut && (
          <ButtonLink href="/logowanie" block>
            {t("signIn")}
          </ButtonLink>
        )}
      </main>
    </div>
  );
}
