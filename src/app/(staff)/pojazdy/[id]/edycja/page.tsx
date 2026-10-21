import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { VehicleForm } from "@/components/staff/record-forms";
import { Page, ScreenHeader } from "@/components/ui/layout";
import { requireStaff } from "@/server/auth/next";
import { isDomainError } from "@/server/errors";
import { getVehicleForStaff, makeModelSuggestions } from "@/server/vehicles/service";
import { updateVehicleAction } from "../actions";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("vehiclePage");
  return { title: t("editTitle") };
}

export default async function EditVehiclePage({ params }: PageProps<"/pojazdy/[id]/edycja">) {
  const actor = await requireStaff();
  const { id } = await params;
  let data;
  try {
    data = await getVehicleForStaff(actor, id);
  } catch (err) {
    if (isDomainError(err) && err.code === "not_found") notFound();
    throw err;
  }
  const t = await getTranslations("vehiclePage");
  const tc = await getTranslations("common");
  const v = data.vehicle;
  return (
    <Page>
      <ScreenHeader eyebrow={`${v.make} ${v.model}`} title={t("editTitle")} />
      <VehicleForm
        action={updateVehicleAction}
        hidden={{ id }}
        suggestions={await makeModelSuggestions()}
        withMileage
        submitLabel={tc("save")}
        defaults={{
          vin: v.vin,
          make: v.make,
          model: v.model,
          version: v.version,
          modelYear: v.modelYear,
          colour: v.colour,
          colourHex: v.colourHex,
          plate: v.plate,
          origin: v.origin,
          engine: v.engine,
          fuel: v.fuel,
          inspectionValidUntil: v.inspectionValidUntil,
          notes: v.notes,
        }}
      />
    </Page>
  );
}
