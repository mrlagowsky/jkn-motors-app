import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { VehicleForm } from "@/components/staff/record-forms";
import { Page, ScreenHeader } from "@/components/ui/layout";
import { requireCapability } from "@/server/auth/next";
import { getCustomerCard } from "@/server/customers/service";
import { isDomainError } from "@/server/errors";
import { makeModelSuggestions } from "@/server/vehicles/service";
import { addVehicleAction } from "../actions";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("customerCard");
  return { title: t("addVehicle") };
}

export default async function AddVehiclePage({ params }: PageProps<"/klienci/[id]/nowe-auto">) {
  const actor = await requireCapability("customers.create");
  const { id } = await params;
  let card;
  try {
    card = await getCustomerCard(actor, id);
  } catch (err) {
    if (isDomainError(err) && err.code === "not_found") notFound();
    throw err;
  }
  const t = await getTranslations("customerCard");
  const tv = await getTranslations("vehicleForm");
  return (
    <Page>
      <ScreenHeader eyebrow={`${card.user.firstName} ${card.user.lastName}`} title={t("addVehicle")} />
      <VehicleForm action={addVehicleAction} hidden={{ id }} suggestions={await makeModelSuggestions()} withMileage submitLabel={tv("save")} />
    </Page>
  );
}
