import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { Page, ScreenHeader } from "@/components/ui/layout";
import { requireStaff } from "@/server/auth/next";
import { isDomainError } from "@/server/errors";
import { getSettings } from "@/server/settings/service";
import { getVehicleForStaff } from "@/server/vehicles/service";
import { staffDirectory } from "@/server/visits/queries";
import { CheckInForm } from "./check-in-form";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("checkIn");
  return { title: t("title") };
}

export default async function NewVisitPage({ params, searchParams }: PageProps<"/pojazdy/[id]/nowa-wizyta">) {
  const actor = await requireStaff();
  const { id } = await params;
  const { wpis } = await searchParams;
  let data;
  try {
    data = await getVehicleForStaff(actor, id);
  } catch (err) {
    if (isDomainError(err) && err.code === "not_found") notFound();
    throw err;
  }
  const t = await getTranslations("checkIn");
  const backfill = wpis === "historyczny";
  const [staff, checklists] = await Promise.all([staffDirectory(), getSettings("checklists")]);
  return (
    <Page>
      <ScreenHeader eyebrow={`${data.vehicle.make} ${data.vehicle.model}${data.vehicle.plate ? ` · ${data.vehicle.plate}` : ""}`} title={backfill ? t("backfillTitle") : t("title")} />
      <CheckInForm
        vehicleId={id}
        staff={staff}
        intakeItems={checklists.intake}
        backfill={backfill}
        defaultUnit={data.vehicle.origin === "usa" ? "mi" : "km"}
        meId={actor.user.id}
      />
    </Page>
  );
}
