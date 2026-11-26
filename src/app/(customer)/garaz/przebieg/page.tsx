import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { MileageCarForm } from "@/components/customer/mileage-car-form";
import { ButtonLink } from "@/components/ui/button";
import { EmptyState, Page, ScreenHeader } from "@/components/ui/layout";
import { vehicleLabel } from "@/lib/vehicle";
import { requireCustomer } from "@/server/auth/next";
import { db } from "@/server/db/client";
import { latestMileage, vehiclesOfCustomer } from "@/server/vehicles/service";
import { updateMileageAction } from "../actions";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("mileageRequest");
  return { title: t("title") };
}

/**
 * /garaz/przebieg: where a mileage question about several cars leads a
 * signed-in customer (F8) — one compact form per active car, the signed-in
 * customer's cars only.
 */
export default async function MileagePage() {
  const actor = await requireCustomer();
  const t = await getTranslations("mileageRequest");
  const cars = await vehiclesOfCustomer(actor.user.id);
  const withLast = await Promise.all(
    cars.map(async (c) => {
      const last = await latestMileage(db, c.id);
      return {
        id: c.id,
        label: vehicleLabel(c),
        unit: c.origin === "usa" ? ("mi" as const) : ("km" as const),
        last: last ? { value: last.value, unit: last.unit, valueKm: last.valueKm, readAt: last.readAt } : null,
      };
    }),
  );
  return (
    <Page narrow>
      <ScreenHeader eyebrow={t("eyebrow")} title={t("title")} lead={t("lead")} />
      {withLast.length === 0 ? (
        <EmptyState>{t("noCars")}</EmptyState>
      ) : (
        <div className="space-y-4">
          {withLast.map((car, i) => (
            <MileageCarForm key={car.id} action={updateMileageAction} hidden={{}} car={car} autoFocus={i === 0} />
          ))}
        </div>
      )}
      <ButtonLink href="/garaz" variant="ghost" block className="mt-6">
        {t("toGarage")}
      </ButtonLink>
    </Page>
  );
}
