import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { ActionForm } from "@/components/ui/action-form";
import { Field, Select, TextArea, Toggle } from "@/components/ui/field";
import { Page, ScreenHeader } from "@/components/ui/layout";
import { requireStaff } from "@/server/auth/next";
import { hasCapability } from "@/server/authz/capabilities";
import { isDomainError } from "@/server/errors";
import { getVehicleForStaff } from "@/server/vehicles/service";
import { addRecommendationAction } from "../actions";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("recommendationForm");
  return { title: t("title") };
}

/** "Found, not yet done" (spec §4): title, reason, severity, due, optional cost range (costs.edit). */
export default async function AddRecommendationPage({ params, searchParams }: PageProps<"/pojazdy/[id]/rekomendacja">) {
  const actor = await requireStaff();
  const { id } = await params;
  const { wizyta } = await searchParams;
  let data;
  try {
    data = await getVehicleForStaff(actor, id);
  } catch (err) {
    if (isDomainError(err) && err.code === "not_found") notFound();
    throw err;
  }
  const t = await getTranslations("recommendationForm");
  const tl = await getTranslations("labels");
  const visitId = typeof wizyta === "string" ? wizyta : data.activeVisit?.id ?? "";
  return (
    <Page narrow>
      <ScreenHeader eyebrow={`${data.vehicle.make} ${data.vehicle.model}`} title={t("title")} />
      <ActionForm action={addRecommendationAction} submitLabel={t("submit")} variant="primary">
        <input type="hidden" name="vehicleId" value={id} />
        <input type="hidden" name="visitId" value={visitId} />
        <Field id="title" name="title" label={t("titleField")} />
        <TextArea id="reason" name="reason" label={t("reason")} rows={3} />
        <Select id="severity" name="severity" label={t("severity")} defaultValue="soon">
          {(["urgent", "soon", "monitor"] as const).map((s) => (
            <option key={s} value={s}>
              {tl(`severity.${s}`)}
            </option>
          ))}
        </Select>
        <div className="grid grid-cols-2 gap-3">
          <Field id="dueDate" name="dueDate" type="date" label={t("dueDate")} />
          <Field id="dueKm" name="dueKm" inputMode="numeric" label={t("dueKm")} />
        </div>
        {hasCapability(actor.user, "costs.edit") && (
          <div className="grid grid-cols-2 gap-3">
            <Field id="costMin" name="costMin" inputMode="decimal" label={`${t("costMin")} (${tl("zl")})`} />
            <Field id="costMax" name="costMax" inputMode="decimal" label={`${t("costMax")} (${tl("zl")})`} />
          </div>
        )}
        <Toggle id="visibleToCustomer" name="visibleToCustomer" label={t("visible")} defaultChecked />
      </ActionForm>
    </Page>
  );
}
