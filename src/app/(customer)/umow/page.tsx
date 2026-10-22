import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { ActionForm } from "@/components/ui/action-form";
import { Field, Select, TextArea } from "@/components/ui/field";
import { EmptyState, Page, ScreenHeader } from "@/components/ui/layout";
import { addDaysToDay, warsawDay } from "@/lib/calendar";
import { requireCustomer } from "@/server/auth/next";
import { now } from "@/server/clock";
import { bookingContext } from "@/server/requests/queries";
import { bookAction } from "../engagement-actions";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("customer.book");
  return { title: t("title") };
}

const one = (v: string | string[] | undefined) => (typeof v === "string" ? v : null);

/**
 * Appointment request (spec §8): car, what for (pre-filled from a reminder,
 * recommendation or campaign), up to 3 preferred days with morning or
 * afternoon, note. Staff confirm a date.
 */
export default async function BookPage({ searchParams }: PageProps<"/umow">) {
  const actor = await requireCustomer();
  const sp = await searchParams;
  const t = await getTranslations("customer.book");
  const ctx = await bookingContext(actor, {
    reminderId: one(sp.przypomnienie),
    recommendationId: one(sp.rekomendacja),
    campaignId: one(sp.kampania),
    vehicleId: one(sp.auto),
  });
  const tomorrow = addDaysToDay(warsawDay(now()), 1);

  return (
    <Page narrow>
      <ScreenHeader title={t("title")} lead={t("lead")} />
      {ctx.cars.length === 0 ? (
        <EmptyState>{t("noCars")}</EmptyState>
      ) : (
        <ActionForm action={bookAction} submitLabel={t("submit")} variant="primary">
          {ctx.reminderId && <input type="hidden" name="reminderId" value={ctx.reminderId} />}
          {ctx.recommendationId && <input type="hidden" name="recommendationId" value={ctx.recommendationId} />}
          {ctx.campaignId && <input type="hidden" name="campaignId" value={ctx.campaignId} />}
          <Select id="vehicleId" name="vehicleId" label={t("car")} defaultValue={ctx.vehicleId ?? undefined}>
            {ctx.cars.map((c) => (
              <option key={c.id} value={c.id}>{[c.nickname || `${c.make} ${c.model}`, c.plate].filter(Boolean).join(" · ")}</option>
            ))}
          </Select>
          <Field id="what" name="what" label={t("what")} hint={t("whatHint")} defaultValue={ctx.what} />
          <fieldset className="space-y-3">
            <legend className="label mb-1 text-muted">{t("slots")}</legend>
            <p className="text-[15px] text-muted">{t("slotsHint")}</p>
            {[0, 1, 2].map((i) => (
              <div key={i} className="grid grid-cols-[1fr_auto] gap-2">
                <Field id={`slot${i}`} name={`slot${i}`} type="date" min={tomorrow} label={t("slotDay", { n: i + 1 })} />
                <Select id={`part${i}`} name={`part${i}`} label={t("slotPart")} defaultValue="morning">
                  <option value="morning">{t("morning")}</option>
                  <option value="afternoon">{t("afternoon")}</option>
                </Select>
              </div>
            ))}
          </fieldset>
          <TextArea id="note" name="note" label={t("note")} rows={3} />
        </ActionForm>
      )}
    </Page>
  );
}
