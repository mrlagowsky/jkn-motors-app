import type { Metadata, Route } from "next";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { Eyebrow } from "@/components/brand/speed-lines";
import { ActionForm } from "@/components/ui/action-form";
import { buttonClass } from "@/components/ui/button-styles";
import { Card, EmptyState, Notice, Page, ScreenHeader } from "@/components/ui/layout";
import { describeJob } from "@/lib/booking";
import { warsawDay } from "@/lib/calendar";
import { formatDayLong, formatDateTime, formatHour, formatKm } from "@/lib/format";
import { requireCustomer } from "@/server/auth/next";
import { appointmentRequestIds, arrivalLabel, bookingConfig, customerAppointments } from "@/server/booking/service";
import { now } from "@/server/clock";
import { eventsForCustomer } from "@/server/events/service";
import { openRemindersForVehicles } from "@/server/reminders/service";
import { canCustomerChangeDate, hasConfirmedDate, isOpenProposal, requestsOfCustomer } from "@/server/requests/service";
import { customerGarage } from "@/server/visits/queries";
import { cancelBookingAction, doneElsewhereAction, snoozeReminderAction } from "../engagement-actions";
import { acceptProposedDateAction, cancelDateAction } from "./actions";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("customer.appointments");
  return { title: t("title") };
}

const day = (d: string) => d.split("-").reverse().join(".");

/**
 * Terminy (spec §8): confirmed visits ("Dodaj do kalendarza"; until the
 * change deadline also "Zmień"/"Poproś o inny termin" and "Odwołaj"),
 * requests waiting for a date, upcoming and overdue reminders of all cars or
 * one car with "Umów", "Przypomnij za miesiąc" and "To już zrobione", and events.
 */
export default async function AppointmentsPage({ searchParams }: PageProps<"/terminy">) {
  const actor = await requireCustomer();
  const sp = await searchParams;
  const only = typeof sp.auto === "string" ? sp.auto : null;
  const highlight = typeof sp.wizyta === "string" ? sp.wizyta : null;
  const justBooked = typeof sp.rezerwacja === "string" ? sp.rezerwacja : null;
  const askedAgain = typeof sp.prosba === "string" ? sp.prosba : null;
  const t = await getTranslations("customer.appointments");
  const tc = await getTranslations("car");
  const te = await getTranslations("events");
  const ts = await getTranslations("bookingServices");
  const cars = await customerGarage(actor);
  const shownCars = only && cars.some((c) => c.id === only) ? cars.filter((c) => c.id === only) : cars;
  const [reminders, requests, invitations, bookings, withBooking, booking] = await Promise.all([
    openRemindersForVehicles(shownCars.map((c) => c.id)),
    requestsOfCustomer(actor),
    eventsForCustomer(actor.user.id),
    customerAppointments(actor),
    appointmentRequestIds(actor.user.id),
    bookingConfig(),
  ]);
  const shownBookings = only ? bookings.filter((b) => b.appointment.vehicleId === only) : bookings;
  const today = warsawDay(now());
  const carName = (id: string | null) => {
    const c = cars.find((x) => x.id === id);
    return c ? c.nickname || `${c.make} ${c.model}` : "";
  };
  // Dates confirmed on a request (not cancelled since); those that took a bay are listed with the bookings.
  const confirmed = requests
    .filter((r) => hasConfirmedDate(r) && r.appointmentAt! > now() && !withBooking.has(r.id))
    .sort((a, b) => a.appointmentAt!.getTime() - b.appointmentAt!.getTime());
  const waiting = requests.filter((r) => r.type === "appointment" && r.status !== "closed");

  return (
    <Page>
      <ScreenHeader title={t("title")} />
      {cars.length > 1 && (
        <nav className="-mx-4 mb-6 flex gap-2 overflow-x-auto px-4 pb-1" aria-label={t("carFilter")}>
          <Link href="/terminy" className={`shrink-0 rounded-full border px-4 py-2 font-semibold ${!only ? "border-red bg-red/15" : "border-line"}`}>{t("allCars")}</Link>
          {cars.map((c) => (
            <Link key={c.id} href={`/terminy?auto=${c.id}` as Route} className={`shrink-0 rounded-full border px-4 py-2 font-semibold ${only === c.id ? "border-red bg-red/15" : "border-line"}`}>
              {c.nickname || `${c.make} ${c.model}`}
            </Link>
          ))}
        </nav>
      )}

      <div className="space-y-6">
        {justBooked && bookings.some((b) => b.appointment.id === justBooked) && <Notice tone="success">{t("bookedNow")}</Notice>}
        {askedAgain && waiting.some((r) => r.id === askedAgain) && <Notice tone="success">{t("newDateSent")}</Notice>}
        {(confirmed.length > 0 || shownBookings.length > 0) && (
          <section>
            <Eyebrow className="mb-3">{t("booked")}</Eyebrow>
            <ul className="space-y-3">
              {shownBookings.map(({ appointment: a, canChange }) => (
                <Card as="li" key={a.id} className={justBooked === a.id || (a.requestId && highlight === a.requestId) ? "border-red/70" : ""}>
                  <p className="display text-2xl">{formatDayLong(a.day)}</p>
                  <p className="text-lg">{a.arrivalTime ? t("atHour", { time: formatHour(a.arrivalTime) }) : t("anyHour", { hours: arrivalLabel(booking, null) })}</p>
                  <p className="mt-1">{[carName(a.vehicleId), describeJob(a.services, a.what, (k) => ts(k))].filter(Boolean).join(" · ")}</p>
                  {!a.arrivalTime && canChange && <p className="text-[15px] text-muted">{t("setHourLater")}</p>}
                  <div className="mt-3 flex flex-wrap gap-2">
                    <a href={`/terminy/ics/${a.id}`} className={buttonClass("secondary")}>{t("addToCalendar")}</a>
                    {canChange && <Link href={`/terminy/zmien/${a.id}` as Route} className={buttonClass("secondary")}>{t("change")}</Link>}
                    {canChange && (
                      <ActionForm action={cancelBookingAction} submitLabel={t("cancel")} variant="ghost" block={false} confirm={t("cancelConfirm")} className="contents">
                        <input type="hidden" name="id" value={a.id} />
                      </ActionForm>
                    )}
                  </div>
                  {!canChange && (
                    <p className="mt-3 text-[15px] text-muted">
                      {t("tooLate")}{" "}
                      <Link href={`/wiadomosci?auto=${a.vehicleId}` as Route} className="font-semibold text-ink underline underline-offset-4">{t("writeToUs")}</Link>
                    </p>
                  )}
                </Card>
              ))}
              {confirmed.map((r) => {
                const canChange = canCustomerChangeDate(r, booking.changeUntilHours);
                // None of the customer's days was free: this one is the workshop's proposal (owner 22.12.2026).
                const proposal = r.payload.proposal;
                const open = isOpenProposal(r);
                return (
                  <Card as="li" key={r.id} className={highlight === r.id || open ? "border-red/70" : ""}>
                    {proposal && (
                      <p className={`label mb-1 ${open ? "text-warning" : "text-muted"}`}>{open ? t("proposedLabel") : t("proposedAcceptedLabel")}</p>
                    )}
                    <p className="display text-2xl">{formatDateTime(r.appointmentAt!)}</p>
                    <p className="mt-1">{[carName(r.vehicleId), describeJob(r.payload.services ?? [], r.payload.what, (k) => ts(k))].filter(Boolean).join(" · ")}</p>
                    {open && <p className="mt-2 text-[15px]">{t("proposedLead", { days: proposal!.requested })}</p>}
                    {open && (
                      <ActionForm action={acceptProposedDateAction} submitLabel={t("proposedAccept")} variant="primary" className="mt-3">
                        <input type="hidden" name="id" value={r.id} />
                      </ActionForm>
                    )}
                    <div className="mt-3 flex flex-wrap gap-2">
                      <a href={`/terminy/ics/${r.id}`} className={buttonClass("secondary")}>{t("addToCalendar")}</a>
                      {canChange && <Link href={`/terminy/inny-termin/${r.id}` as Route} className={buttonClass("secondary")}>{t("askNewDate")}</Link>}
                      {canChange && (
                        <ActionForm action={cancelDateAction} submitLabel={t("cancel")} variant="ghost" block={false} confirm={t("cancelConfirm")} className="contents">
                          <input type="hidden" name="id" value={r.id} />
                        </ActionForm>
                      )}
                    </div>
                    {!canChange && (
                      <p className="mt-3 text-[15px] text-muted">
                        {t("tooLate")}{" "}
                        <Link href={`/wiadomosci?auto=${r.vehicleId}` as Route} className="font-semibold text-ink underline underline-offset-4">{t("writeToUs")}</Link>
                      </p>
                    )}
                  </Card>
                );
              })}
            </ul>
          </section>
        )}

        {waiting.length > 0 && (
          <section>
            <Eyebrow className="mb-3">{t("waiting")}</Eyebrow>
            <ul className="divide-y divide-line border-y border-line">
              {waiting.map((r) => (
                <li key={r.id} className="py-3">
                  <p className="font-semibold">{describeJob(r.payload.services ?? [], r.payload.what, (k) => ts(k))}</p>
                  {/* Asked to move a confirmed date: that date is released. */}
                  <p className="text-[15px] text-muted">{carName(r.vehicleId)} · {r.appointmentAt ? t("waitingNewDateHint") : t("waitingHint")}</p>
                </li>
              ))}
            </ul>
          </section>
        )}

        <section>
          <Eyebrow className="mb-3">{t("upcoming")}</Eyebrow>
          {reminders.length === 0 ? (
            <EmptyState>{t("empty")}</EmptyState>
          ) : (
            <ul className="space-y-3">
              {reminders.map((r) => {
                const snoozed = r.snoozedUntil && r.snoozedUntil > today;
                const due = [r.dueDate ? tc("due", { date: day(r.dueDate) }) : null, r.dueKm != null ? tc("dueKm", { km: formatKm(r.dueKm) }) : null].filter(Boolean).join(" · ");
                return (
                  <Card as="li" key={r.id}>
                    <p className={`label mb-1 ${r.state === "overdue" ? "text-danger" : r.state === "due" || r.state === "due_soon" ? "text-warning" : "text-muted"}`}>
                      {carName(r.vehicleId)} · {t(`states.${r.state}`)}
                    </p>
                    <p className="text-lg font-bold">{r.title}</p>
                    <p className="text-[15px] text-muted">{due}</p>
                    {r.whyItMatters && <p className="mt-1 text-[15px]">{r.whyItMatters}</p>}
                    {r.customerReportedDoneAt ? (
                      <p className="mt-3 text-[15px] text-muted">{t("doneReportedNote")}</p>
                    ) : (
                      // No "Umów" on each one (owner 22.12.2026): "Umów wizytę" at the top and in the bottom bar.
                      <div className="mt-3 space-y-2">
                        <div className="grid grid-cols-2 gap-2">
                          {snoozed ? (
                            <p className="self-center text-[15px] text-muted">{t("snoozedUntil", { date: day(r.snoozedUntil!) })}</p>
                          ) : (
                            <ActionForm action={snoozeReminderAction} submitLabel={t("snooze")} className="space-y-2">
                              <input type="hidden" name="reminderId" value={r.id} />
                            </ActionForm>
                          )}
                          <ActionForm action={doneElsewhereAction} submitLabel={t("alreadyDone")} variant="ghost" className="space-y-2">
                            <input type="hidden" name="reminderId" value={r.id} />
                          </ActionForm>
                        </div>
                      </div>
                    )}
                  </Card>
                );
              })}
            </ul>
          )}
        </section>

        {invitations.length > 0 && (
          <section>
            <Eyebrow className="mb-3">{te("title")}</Eyebrow>
            <ul className="divide-y divide-line border-y border-line">
              {invitations.map(({ event, rsvp }) => (
                <li key={event.id}>
                  <Link href={`/wydarzenia/${event.id}` as Route} className="flex min-h-touch items-center justify-between gap-3 py-3 hover:text-red2">
                    <span>
                      <span className="block font-bold">{event.title}</span>
                      <span className="block text-[15px] text-muted">{formatDateTime(event.startsAt)}</span>
                    </span>
                    <span className="text-[15px] text-muted">{rsvp ? te(`status_${rsvp.status}`) : te("noAnswer")}</span>
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
    </Page>
  );
}
