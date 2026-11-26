import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { Eyebrow } from "@/components/brand/speed-lines";
import { ArrivalList } from "@/components/staff/arrival-list";
import { VehicleList, VehicleSearch } from "@/components/staff/vehicle-search";
import { ButtonLink } from "@/components/ui/button";
import { EmptyState, Notice, Page, ScreenHeader } from "@/components/ui/layout";
import { warsawDay } from "@/lib/calendar";
import { requireStaff } from "@/server/auth/next";
import { hasCapability } from "@/server/authz/capabilities";
import { plannedArrivals } from "@/server/booking/service";
import { now } from "@/server/clock";
import { recentVehicles } from "@/server/search/service";
import { activeVisitsByVehicle } from "@/server/vehicles/service";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("workshopView.checkInPicker");
  return { title: t("title") };
}

/**
 * "Przyjmij auto" (F9, F13): the check-in picker for both views. Today's and missed
 * arrivals with one-tap "Przyjmij", a car search (plate, VIN, make) and recently opened
 * cars. New customers and cars only with customers.create; otherwise "ask the office".
 */
export default async function CheckInPickerPage() {
  const actor = await requireStaff();
  const t = await getTranslations("workshopView.checkInPicker");
  const today = warsawDay(now());
  const [planned, recent] = await Promise.all([plannedArrivals(actor), recentVehicles(actor)]);
  const arrivals = planned.filter((p) => p.day <= today).sort((a, b) => a.at.getTime() - b.at.getTime());
  const active = await activeVisitsByVehicle([...new Set(arrivals.map((a) => a.vehicleId))]);
  const inside = new Map([...active].map(([vehicleId, v]) => [vehicleId, { id: v.id, number: v.number }]));
  const canCreate = hasCapability(actor.user, "customers.create");

  return (
    <Page>
      <ScreenHeader title={t("title")} lead={t("lead")} />
      <div className="space-y-10">
        <section aria-labelledby="przyjazdy-title">
          <Eyebrow className="mb-3"><span id="przyjazdy-title">{t("arrivalsTitle")} · {arrivals.length}</span></Eyebrow>
          {arrivals.length === 0 ? <EmptyState>{t("arrivalsEmpty")}</EmptyState> : <ArrivalList arrivals={arrivals} inside={inside} today={today} />}
        </section>

        <section aria-labelledby="szukaj-auta-title">
          <Eyebrow className="mb-3"><span id="szukaj-auta-title">{t("searchTitle")}</span></Eyebrow>
          <VehicleSearch
            checkIn
            autoFocus={arrivals.length === 0}
            renderEmpty={
              recent.length > 0 ? (
                <div className="mt-6">
                  <p className="label mb-2 text-muted">{t("recentTitle")}</p>
                  <VehicleList rows={recent} checkIn />
                </div>
              ) : null
            }
          />
        </section>

        <section>
          {canCreate ? (
            <ButtonLink href="/nowy-klient" variant="secondary" block>
              {t("newCustomer")}
            </ButtonLink>
          ) : (
            <Notice tone="info">{t("askOffice")}</Notice>
          )}
        </section>
      </div>
    </Page>
  );
}
