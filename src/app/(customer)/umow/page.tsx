import type { Metadata, Route } from "next";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { SlotPicker } from "@/components/customer/slot-picker";
import { ActionForm } from "@/components/ui/action-form";
import { Checkbox, Field, GroupError, Select, TextArea } from "@/components/ui/field";
import { EmptyState, Page, ScreenHeader } from "@/components/ui/layout";
import { BOOKING_SERVICES, dropOffHours } from "@/lib/booking";
import { addDaysToDay, warsawDay } from "@/lib/calendar";
import { formatHour } from "@/lib/format";
import { requireCustomer } from "@/server/auth/next";
import { bookingConfig, bookingOptions } from "@/server/booking/service";
import { now } from "@/server/clock";
import { bookingContext } from "@/server/requests/queries";
import { bookAction, bookOnlineAction } from "../engagement-actions";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("customer.book");
  return { title: t("title") };
}

const one = (v: string | string[] | undefined) => (typeof v === "string" ? v : null);

/**
 * "Umów wizytę" (spec §8, US-C03; owner's changes 02.11.2026). With online
 * booking on: car, what it needs (several services), a free day and the hour
 * the car comes — or "jeszcze nie wiem" — booked at once. Otherwise, or when
 * no free day suits, a request with up to 3 days that staff confirm. Pre-filled
 * from a reminder, recommendation or campaign — or, from a car's page, with
 * everything due on that car (owner 22.12.2026).
 */
export default async function BookPage({ searchParams }: PageProps<"/umow">) {
  const actor = await requireCustomer();
  const sp = await searchParams;
  const t = await getTranslations("customer.book");
  const ts = await getTranslations("bookingServices");
  const ctx = await bookingContext(actor, {
    reminderId: one(sp.przypomnienie),
    recommendationId: one(sp.rekomendacja),
    campaignId: one(sp.kampania),
    vehicleId: one(sp.auto),
  });
  const [options, config] = await Promise.all([bookingOptions(), bookingConfig()]);
  const asRequest = !options.enabled || sp.prosba === "1";
  const tomorrow = addDaysToDay(warsawDay(now()), 1);
  const services = BOOKING_SERVICES.map((key) => ({ key, label: ts(key) }));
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
      {/* One reminder, or all due on the car "Umów wizytę" came from; those of another car chosen below are ignored. */}
      {ctx.reminderIds.map((id) => (
        <input key={id} type="hidden" name="reminderIds" value={id} />
      ))}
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
  const whatField = <TextArea id="what" name="what" label={t("whatOptional")} hint={t("whatHint")} defaultValue={ctx.what} rows={2} />;

  if (ctx.cars.length === 0) {
    return (
      <Page narrow>
        <ScreenHeader title={t("title")} />
        <EmptyState>{t("noCars")}</EmptyState>
      </Page>
    );
  }

  if (!asRequest && options.enabled) {
    return (
      <Page narrow>
        <ScreenHeader title={t("title")} lead={t("leadBooking")} />
        <ActionForm action={bookOnlineAction} submitLabel={t("submitBooking")} variant="primary">
          {hidden}
          {carSelect}
          <SlotPicker
            services={services}
            rules={options.rules}
            offers={options.offers}
            days={options.days}
            hours={options.hours}
            openFrom={options.openFrom}
            openTo={options.openTo}
          />
          {whatField}
          <TextArea id="note" name="note" label={t("note")} rows={2} />
        </ActionForm>
        <p className="mt-6 text-center">
          <Link href={switchHref(true)} className="inline-flex min-h-touch items-center font-semibold underline underline-offset-4">{t("requestInstead")}</Link>
        </p>
      </Page>
    );
  }

  const hours = dropOffHours(config.openFrom, config.openTo);
  return (
    <Page narrow>
      <ScreenHeader title={t("title")} lead={options.enabled ? t("leadRequest") : t("lead")} />
      <ActionForm action={bookAction} submitLabel={t("submit")} variant="primary">
        {hidden}
        {carSelect}
        <fieldset>
          <legend className="label mb-1 text-muted">{t("services")}</legend>
          <p className="mb-1 text-[15px] text-muted">{t("servicesHint")}</p>
          <div className="grid sm:grid-cols-2">
            {services.map((s) => (
              <Checkbox key={s.key} id={`service-${s.key}`} name="services" value={s.key} label={s.label} />
            ))}
          </div>
          <GroupError name="services" />
        </fieldset>
        {whatField}
        <fieldset className="space-y-3">
          <legend className="label mb-1 text-muted">{t("slots")}</legend>
          <p className="text-[15px] text-muted">{t("slotsHint")}</p>
          {[0, 1, 2].map((i) => (
            <div key={i} className="grid grid-cols-[1fr_auto] gap-2">
              <Field id={`slot${i}`} name={`slot${i}`} type="date" min={tomorrow} label={t("slotDay", { n: i + 1 })} />
              <Select id={`time${i}`} name={`time${i}`} label={t("slotTime")} defaultValue="">
                <option value="">{t("timeFlexibleShort", { from: formatHour(config.openFrom), to: formatHour(config.openTo) })}</option>
                {hours.map((h) => (
                  <option key={h} value={h}>{formatHour(h)}</option>
                ))}
              </Select>
            </div>
          ))}
        </fieldset>
        <TextArea id="note" name="note" label={t("note")} rows={2} />
      </ActionForm>
      {options.enabled && (
        <p className="mt-6 text-center">
          <Link href={switchHref(false)} className="inline-flex min-h-touch items-center font-semibold underline underline-offset-4">{t("backToBooking")}</Link>
        </p>
      )}
    </Page>
  );
}
