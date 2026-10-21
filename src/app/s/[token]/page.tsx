import { and, desc, eq, inArray } from "drizzle-orm";
import type { Metadata, Route } from "next";
import { getTranslations } from "next-intl/server";
import { redirect } from "next/navigation";
import { Logo } from "@/components/brand/logo";
import { CustomerVisitView } from "@/components/customer/visit-view";
import { ButtonLink } from "@/components/ui/button";
import { Notice } from "@/components/ui/layout";
import { getActor } from "@/server/auth/next";
import { db } from "@/server/db/client";
import { vehicles, visits } from "@/server/db/schema";
import { vehicleLabel } from "@/lib/vehicle";
import { openShortLink } from "@/server/notify/short-links";
import { visitViewForCustomer } from "@/server/visits/queries";
import { ACTIVE_STATUSES } from "@/server/visits/rules";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("customerVisit");
  return { title: t("timeline"), robots: { index: false } };
}

/**
 * Short link from an SMS or e-mail (spec §6). The owner, signed in, goes
 * straight to the screen. Someone not signed in sees a read-only view of that
 * one visit for 30 days — progress photos and status, no costs, no other
 * cars — and an invitation to sign in. Another signed-in customer sees
 * nothing of it (spec §15 scenario 5).
 */
export default async function ShortLinkPage({ params }: PageProps<"/s/[token]">) {
  const { token } = await params;
  const t = await getTranslations("customerVisit");
  const actor = await getActor();
  const link = await openShortLink(token);
  if (link && actor?.user.id === link.customerId) redirect(link.target as Route);
  const otherCustomer = !!link && actor?.user.role === "customer";

  let view = null;
  let note: string | null = otherCustomer ? t("otherAccount") : null;
  if (otherCustomer) {
    // Nothing from another customer's link.
  } else if (link?.scope.type === "visit") {
    const [row] = await db
      .select({ visit: visits, vehicle: vehicles })
      .from(visits)
      .innerJoin(vehicles, eq(vehicles.id, visits.vehicleId))
      .where(eq(visits.id, link.scope.visitId))
      .limit(1);
    // The link stays bound to the customer it was sent to.
    if (row && row.visit.customerId === link.customerId) {
      view = await visitViewForCustomer(row.visit, row.vehicle, link.customerId, { withCosts: false });
    }
  } else if (link?.scope.type === "vehicle") {
    // A car link (one-to-one SMS): the car's current visit, read-only; history needs signing in.
    const [car] = await db
      .select()
      .from(vehicles)
      .where(and(eq(vehicles.id, link.scope.vehicleId), eq(vehicles.currentOwnerId, link.customerId)))
      .limit(1);
    if (car) {
      const [current] = await db
        .select()
        .from(visits)
        .where(
          and(eq(visits.vehicleId, car.id), eq(visits.customerId, link.customerId), inArray(visits.status, ACTIVE_STATUSES), eq(visits.isBackfill, false)),
        )
        .orderBy(desc(visits.checkedInAt))
        .limit(1);
      if (current) view = await visitViewForCustomer(current, car, link.customerId, { withCosts: false });
      else note = t("vehicleLink", { car: vehicleLabel(car) });
    }
  } else if (link?.scope.type === "garage") {
    note = t("garageLink");
  }

  return (
    <div className="min-h-dvh">
      <header className="mx-auto max-w-3xl px-4 pt-6 pb-2">
        <Logo variant="compact" width={110} />
      </header>
      <main id="main" className="mx-auto max-w-3xl space-y-6 px-4 pt-4 pb-16">
        {view ? (
          <>
            <Notice tone="info">{t("readOnly")}</Notice>
            <CustomerVisitView view={view} />
          </>
        ) : note ? (
          <Notice tone={otherCustomer ? "warning" : "info"}>{note}</Notice>
        ) : (
          <Notice tone="warning">{t("linkInvalid")}</Notice>
        )}
        <ButtonLink href="/logowanie" block>
          {t("signIn")}
        </ButtonLink>
      </main>
    </div>
  );
}
