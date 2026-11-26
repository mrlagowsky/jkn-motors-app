import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { ActionForm } from "@/components/ui/action-form";
import { Field, TextArea } from "@/components/ui/field";
import { Page, ScreenHeader } from "@/components/ui/layout";
import { requireOfficeView } from "@/server/auth/next";
import { isDomainError } from "@/server/errors";
import { getVehicleForStaff } from "@/server/vehicles/service";
import { addReminderAction } from "../actions";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("reminderForm");
  return { title: t("title") };
}

/** Manual reminder (spec §5: an employee adds one — title, date and/or mileage, note). */
export default async function AddReminderPage({ params }: PageProps<"/pojazdy/[id]/przypomnienie">) {
  const actor = await requireOfficeView();
  const { id } = await params;
  let data;
  try {
    data = await getVehicleForStaff(actor, id);
  } catch (err) {
    if (isDomainError(err) && err.code === "not_found") notFound();
    throw err;
  }
  const t = await getTranslations("reminderForm");
  return (
    <Page narrow>
      <ScreenHeader eyebrow={`${data.vehicle.make} ${data.vehicle.model}`} title={t("title")} />
      <ActionForm action={addReminderAction} submitLabel={t("submit")} variant="primary">
        <input type="hidden" name="vehicleId" value={id} />
        <Field id="title" name="title" label={t("titleField")} />
        <div className="grid grid-cols-2 gap-3">
          <Field id="dueDate" name="dueDate" type="date" label={t("dueDate")} />
          <Field id="dueKm" name="dueKm" inputMode="numeric" label={t("dueKm")} />
        </div>
        <TextArea id="note" name="note" label={t("note")} rows={2} />
      </ActionForm>
    </Page>
  );
}
