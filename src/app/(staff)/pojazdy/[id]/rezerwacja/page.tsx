import type { Metadata, Route } from "next";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { ActionForm } from "@/components/ui/action-form";
import { Checkbox, Field, GroupError, Select, TextArea } from "@/components/ui/field";
import { Notice, Page, ScreenHeader } from "@/components/ui/layout";
import { BOOKING_SERVICES, dropOffHours } from "@/lib/booking";
import { addDaysToDay, warsawDay } from "@/lib/calendar";
import { formatHour } from "@/lib/format";
import { requireOfficeView } from "@/server/auth/next";
import { bookingConfig, listBays } from "@/server/booking/service";
import { now } from "@/server/clock";
import { isDomainError } from "@/server/errors";
import { getVehicleForStaff } from "@/server/vehicles/service";
import { staffBookAction, staffBookDateAction } from "../../../terminarz/actions";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("booking");
  return { title: t("newTitle") };
}

/** How long a booking may hold a bay when staff set it by hand, in half-days. */
const LENGTHS = [1, 2, 3, 4, 6, 10, 20];

/**
 * Booking made by staff (US-S01): what the car needs, the day and hour (or
 * none yet), a bay or none, and — for long jobs such as a renovation — how
 * long it holds the bay. The customer is told at once. Without the Terminarz
 * (no booking days set) the office still books a customer who called: a
 * confirmed date with an hour (owner 22.12.2026).
 */
export default async function StaffBookingPage({ params }: PageProps<"/pojazdy/[id]/rezerwacja">) {
  const actor = await requireOfficeView();
  const { id } = await params;
  let data;
  try {
    data = await getVehicleForStaff(actor, id);
  } catch (err) {
    if (isDomainError(err) && err.code === "not_found") notFound();
    throw err;
  }
  const t = await getTranslations("booking");
  const ts = await getTranslations("bookingServices");
  const to = await getTranslations("vehicleOwner");
  const [config, bays] = await Promise.all([bookingConfig(), listBays()]);
  const { vehicle, owner } = data;
  const tomorrow = addDaysToDay(warsawDay(now()), 1);

  return (
    <Page narrow>
      <ScreenHeader eyebrow={`${vehicle.make} ${vehicle.model}${vehicle.plate ? ` · ${vehicle.plate}` : ""}${owner ? ` · ${owner.firstName} ${owner.lastName}` : ""}`.trim()} title={t("newTitle")} lead={config.enabled ? t("newLead") : undefined} />
      {!owner ? (
        // A car without an owner can't be booked (vehicle_no_owner): attach it first.
        <Notice tone="warning">
          {actor.user.role === "admin" ? to("bookingNoOwner") : to("bookingNoOwnerAsk")}{" "}
          {actor.user.role === "admin" && (
            <Link href={`/pojazdy/${vehicle.id}/wlasciciel` as Route} className="font-semibold underline underline-offset-4">{to("attach")}</Link>
          )}
        </Notice>
      ) : !config.enabled ? (
        // Without the Terminarz (no booking days set): a confirmed date, as when answering a request (owner 22.12.2026).
        <div className="space-y-4">
          <Notice tone="info">{t("dateOnlyLead")}</Notice>
          <ActionForm action={staffBookDateAction} submitLabel={t("dateOnlySubmit")} variant="primary">
            <input type="hidden" name="vehicleId" value={vehicle.id} />
            <fieldset>
              <legend className="label mb-1 text-muted">{t("services")}</legend>
              <div className="grid sm:grid-cols-2">
                {BOOKING_SERVICES.map((s) => (
                  <Checkbox key={s} id={`service-${s}`} name="services" value={s} label={ts(s)} />
                ))}
              </div>
              <GroupError name="services" />
            </fieldset>
            <TextArea id="what" name="what" label={t("what")} rows={2} />
            <div className="grid grid-cols-[1fr_auto] gap-2">
              <Field id="day" name="day" type="date" min={warsawDay(now())} label={t("day")} defaultValue={tomorrow} />
              <Field id="time" name="time" type="time" label={t("hour")} defaultValue="09:00" />
            </div>
            <TextArea id="note" name="note" label={t("note")} rows={2} />
          </ActionForm>
          {actor.user.role === "admin" && (
            <p className="text-[15px] text-muted">
              {t("dateOnlyAdmin")}{" "}
              <Link href={"/admin/ustawienia" as Route} className="font-semibold text-ink underline underline-offset-4">{t("openSettings")}</Link>
            </p>
          )}
        </div>
      ) : (
        <ActionForm action={staffBookAction} submitLabel={t("submit")} variant="primary">
          <input type="hidden" name="vehicleId" value={vehicle.id} />
          <fieldset>
            <legend className="label mb-1 text-muted">{t("services")}</legend>
            <div className="grid sm:grid-cols-2">
              {BOOKING_SERVICES.map((s) => (
                <Checkbox key={s} id={`service-${s}`} name="services" value={s} label={ts(s)} />
              ))}
            </div>
            <GroupError name="services" />
          </fieldset>
          <TextArea id="what" name="what" label={t("what")} rows={2} />
          <div className="grid grid-cols-[1fr_auto] gap-2">
            <Field id="day" name="day" type="date" min={warsawDay(now())} label={t("day")} defaultValue={tomorrow} />
            <Select id="time" name="time" label={t("hour")} defaultValue="">
              <option value="">{t("anyHour", { from: formatHour(config.openFrom), to: formatHour(config.openTo) })}</option>
              {dropOffHours(config.openFrom, config.openTo).map((h) => (
                <option key={h} value={h}>{formatHour(h)}</option>
              ))}
            </Select>
          </div>
          <div className="grid gap-2 sm:grid-cols-2">
            <Select id="bay" name="bay" label={t("bayChoice")} defaultValue="auto">
              <option value="auto">{t("bayAuto")}</option>
              {bays.filter((b) => b.active).map((b) => (
                <option key={b.id} value={b.id}>{b.name}</option>
              ))}
              <option value="none">{t("noBay")}</option>
            </Select>
            <Select id="halfDays" name="halfDays" label={t("length")} defaultValue="">
              <option value="">{t("lengthAuto")}</option>
              {LENGTHS.map((n) => (
                <option key={n} value={n}>{t("lengthHalfDays", { n })}</option>
              ))}
            </Select>
          </div>
          <TextArea id="note" name="note" label={t("note")} rows={2} />
        </ActionForm>
      )}
    </Page>
  );
}
