import { asc, inArray } from "drizzle-orm";
import type { Metadata, Route } from "next";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { SlotPicker } from "@/components/customer/slot-picker";
import { ActionForm } from "@/components/ui/action-form";
import { Field, Select, TextArea } from "@/components/ui/field";
import { EmptyState, Page, ScreenHeader } from "@/components/ui/layout";
import { addDaysToDay, warsawDay } from "@/lib/calendar";
import { requireCustomer } from "@/server/auth/next";
import { BOOKING_CATEGORIES, bookingOptions } from "@/server/booking/service";
import { now } from "@/server/clock";
import { db } from "@/server/db/client";
import { serviceCategories } from "@/server/db/schema";
import { bookingContext } from "@/server/requests/queries";
import { bookAction, bookOnlineAction } from "../engagement-actions";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("customer.book");
  return { title: t("title") };
}

const one = (v: string | string[] | undefined) => (typeof v === "string" ? v : null);

/**
 * "Umów wizytę" (spec §8, US-C03). With online booking on: car, kind of work,
 * a free drop-off from the bay capacity, booked at once. Otherwise — or when
 * no free date suits — a request with up to 3 preferred days that staff
 * confirm. Pre-filled from a reminder, recommendation or campaign.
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
  const options = await bookingOptions();
  const asRequest = !options.enabled || sp.prosba === "1";
  const tomorrow = addDaysToDay(warsawDay(now()), 1);
  // The same pre-fill, switching between booking and a request.
  const keep = new URLSearchParams(
    Object.entries({ przypomnienie: ctx.reminderId, rekomendacja: ctx.recommendationId, kampania: ctx.campaignId, auto: one(sp.auto) }).filter(
      (e): e is [string, string] => !!e[1],
    ),
  );
  const switchHref = (request: boolean) => {
    const q = new URLSearchParams(keep);
    if (request) q.set("prosba", "1");
    const s = q.toString();
    return (s ? `/umow?${s}` : "/umow") as Route;
  };

  const hidden = (
    <>
      {ctx.reminderId && <input type="hidden" name="reminderId" value={ctx.reminderId} />}
      {ctx.recommendationId && <input type="hidden" name="recommendationId" value={ctx.recommendationId} />}
      {ctx.campaignId && <input type="hidden" name="campaignId" value={ctx.campaignId} />}
    </>
  );
  const carSelect = (
    <Select id="vehicleId" name="vehicleId" label={t("car")} defaultValue={ctx.vehicleId ?? undefined}>
      {ctx.cars.map((c) => (
        <option key={c.id} value={c.id}>{[c.nickname || `${c.make} ${c.model}`, c.plate].filter(Boolean).join(" · ")}</option>
      ))}
    </Select>
  );

  if (ctx.cars.length === 0) {
    return (
      <Page narrow>
        <ScreenHeader title={t("title")} />
        <EmptyState>{t("noCars")}</EmptyState>
      </Page>
    );
  }

  if (!asRequest && options.enabled) {
    const names = await db
      .select({ id: serviceCategories.id, name: serviceCategories.name })
      .from(serviceCategories)
      .where(inArray(serviceCategories.id, [...BOOKING_CATEGORIES]))
      .orderBy(asc(serviceCategories.sortOrder));
    const categories = BOOKING_CATEGORIES.map((id) => ({ id, name: names.find((n) => n.id === id)?.name ?? id }));
    return (
      <Page narrow>
        <ScreenHeader title={t("title")} lead={t("leadBooking")} />
        <ActionForm action={bookOnlineAction} submitLabel={t("submitBooking")} variant="primary">
          {hidden}
          {carSelect}
          <SlotPicker categories={categories} defaultCategory="mechanika" days={options.days} times={options.times} free={options.free} halfDays={options.halfDays} />
          <Field id="what" name="what" label={t("what")} hint={t("whatHint")} defaultValue={ctx.what} />
          <TextArea id="note" name="note" label={t("note")} rows={3} />
        </ActionForm>
        <p className="mt-6 text-center">
          <Link href={switchHref(true)} className="inline-flex min-h-touch items-center font-semibold underline underline-offset-4">{t("requestInstead")}</Link>
        </p>
      </Page>
    );
  }

  return (
    <Page narrow>
      <ScreenHeader title={t("title")} lead={options.enabled ? t("leadRequest") : t("lead")} />
      <ActionForm action={bookAction} submitLabel={t("submit")} variant="primary">
        {hidden}
        {carSelect}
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
      {options.enabled && (
        <p className="mt-6 text-center">
          <Link href={switchHref(false)} className="inline-flex min-h-touch items-center font-semibold underline underline-offset-4">{t("backToBooking")}</Link>
        </p>
      )}
    </Page>
  );
}
