import type { Metadata, Route } from "next";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { ActionForm } from "@/components/ui/action-form";
import { buttonClass } from "@/components/ui/button-styles";
import { Field, Select, TextArea, Toggle } from "@/components/ui/field";
import { Card, Notice, Page, ScreenHeader } from "@/components/ui/layout";
import { addDaysToDay, warsawClock, warsawDay } from "@/lib/calendar";
import { formatDateTime, formatHour } from "@/lib/format";
import { formatPhone } from "@/lib/identity";
import { describeJob } from "@/lib/booking";
import { vehicleLabel } from "@/lib/vehicle";
import { requireOfficeView } from "@/server/auth/next";
import { now } from "@/server/clock";
import { isDomainError } from "@/server/errors";
import { getRequestForStaff, hasConfirmedDate } from "@/server/requests/service";
import { activeVisitsByVehicle } from "@/server/vehicles/service";
import { staffDirectory } from "@/server/visits/queries";
import { answerAction, assignAction, cancelDateAction, closeRequestAction, confirmAction, linkRequestAction } from "../../actions";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("staff.toContact");
  return { title: t("requestTitle") };
}

const day = (d: string) => d.split("-").reverse().join(".");
/** Outcomes the app sets; any other is staff's own words. */
const APP_OUTCOMES = ["booked", "answered", "cancelled", "arrived"];

/**
 * One customer request (spec §9): assign, confirm a date, answer, close with
 * an outcome. A confirmed date can be moved or cancelled here (a customer
 * calling, a car that never came), and a cancelled one confirmed anew.
 */
export default async function RequestPage({ params, searchParams }: PageProps<"/do-kontaktu/prosby/[id]">) {
  const actor = await requireOfficeView();
  const { id } = await params;
  const justBooked = (await searchParams).umowiono === "1";
  let data;
  try {
    data = await getRequestForStaff(actor, id);
  } catch (err) {
    if (isDomainError(err) && err.code === "not_found") notFound();
    throw err;
  }
  const t = await getTranslations("staff.toContact");
  const ts = await getTranslations("bookingServices");
  const tb = await getTranslations("booking");
  const staff = await staffDirectory();
  const { request: r, customer, vehicle, booking } = data;
  const closed = r.status === "closed";
  const confirmed = hasConfirmedDate(r);
  const inside = confirmed && r.vehicleId ? (await activeVisitsByVehicle([r.vehicleId])).get(r.vehicleId) : undefined;
  const cancelled = r.type === "appointment" && closed && r.outcome === "cancelled";
  // The customer asked for another date after one was confirmed: that one stays on the request.
  const reopened = !closed && r.type === "appointment" && !!r.appointmentAt;
  const today = warsawDay(now());
  const tomorrow = addDaysToDay(today, 1);
  const firstSlot = r.payload.slots?.[0]?.date ?? tomorrow;
  const firstTime = r.payload.slots?.[0]?.time ?? (r.payload.slots?.[0]?.part === "afternoon" ? "13:00" : "09:00");
  const ahead = !!r.appointmentAt && r.appointmentAt > now();
  // A date form: day and hour, pre-filled.
  const dateFields = (prefix: string, d: string, time: string) => (
    <div className="grid grid-cols-[1fr_auto] gap-2">
      <Field id={`${prefix}day`} name="day" type="date" label={t("day")} defaultValue={d} />
      <Field id={`${prefix}time`} name="time" type="time" label={t("time")} defaultValue={time} />
    </div>
  );

  return (
    <Page narrow>
      <ScreenHeader eyebrow={`${t(`types.${r.type}`)}${r.source === "staff" ? ` · ${t("sourceStaff")}` : ""} · ${formatDateTime(r.createdAt)}`} title={`${customer.firstName} ${customer.lastName}`.trim()} />
      <div className="space-y-6">
        <Card>
          <dl className="space-y-2">
            {customer.phone && (
              <div>
                <dt className="label text-muted">{t("phone")}</dt>
                <dd><a href={`tel:${customer.phone}`} className="font-semibold underline underline-offset-4">{formatPhone(customer.phone)}</a></dd>
              </div>
            )}
            {vehicle && (
              <div>
                <dt className="label text-muted">{t("car")}</dt>
                <dd><Link href={`/pojazdy/${vehicle.id}` as Route} className="underline underline-offset-4">{vehicleLabel(vehicle)}{vehicle.plate ? ` · ${vehicle.plate}` : ""}</Link></dd>
              </div>
            )}
            {r.payload.services?.length ? (
              <div>
                <dt className="label text-muted">{t("services")}</dt>
                <dd>{describeJob(r.payload.services, null, (k) => ts(k))}</dd>
              </div>
            ) : null}
            {r.payload.what && (
              <div>
                <dt className="label text-muted">{t("what")}</dt>
                <dd>{r.payload.what}</dd>
              </div>
            )}
            {r.payload.slots?.length ? (
              <div>
                <dt className="label text-muted">{t("slots")}</dt>
                <dd>
                  {r.payload.slots
                    .map((s) => `${day(s.date)} ${s.time ? t("slotAt", { time: formatHour(s.time) }) : s.part ? t(`parts.${s.part}`) : t("slotAnyTime")}`)
                    .join(" · ")}
                </dd>
              </div>
            ) : null}
            {r.payload.question && (
              <div>
                <dt className="label text-muted">{t("question")}</dt>
                <dd className="whitespace-pre-line">{r.payload.question}</dd>
              </div>
            )}
            {r.payload.note && (
              <div>
                <dt className="label text-muted">{t("note")}</dt>
                <dd className="whitespace-pre-line">{r.payload.note}</dd>
              </div>
            )}
            {r.answer && (
              <div>
                <dt className="label text-muted">{t("answerLabel")}{r.answeredAt ? ` · ${formatDateTime(r.answeredAt)}` : ""}</dt>
                <dd className="whitespace-pre-line">{r.answer}</dd>
              </div>
            )}
          </dl>
          <div className="mt-4 flex flex-wrap gap-2">
            {r.type === "quote" && r.payload.visitId && (
              <Link href={`/wizyty/${r.payload.visitId}?tab=pozycje#wycena` as Route} className={buttonClass("primary")}>{t("openQuote")}</Link>
            )}
            <Link href={`/klienci/${customer.id}` as Route} className={buttonClass("secondary")}>{t("openCustomer")}</Link>
          </div>
        </Card>

        {closed ? (
          <>
            {justBooked && confirmed && <Notice tone="success">{t("bookedByPhone")}</Notice>}
            {confirmed && r.payload.proposal && (
              <Notice tone={r.payload.proposal.acceptedAt ? "success" : "warning"}>
                {r.payload.proposal.acceptedAt
                  ? t("proposalAccepted", { days: r.payload.proposal.requested, date: formatDateTime(new Date(r.payload.proposal.acceptedAt)) })
                  : t("proposalWaiting", { days: r.payload.proposal.requested })}
              </Notice>
            )}
            <Notice tone={cancelled ? "warning" : "success"}>
              {t("closedNote", { outcome: r.outcome && APP_OUTCOMES.includes(r.outcome) ? t(`outcome_${r.outcome}`) : (r.outcome ?? "") })}
              {r.appointmentAt && r.type === "appointment" ? ` · ${formatDateTime(r.appointmentAt)}` : ""}
            </Notice>
            {booking && (
              <p className="text-[15px] text-muted">
                {t("inBooking", { status: tb(`status_${booking.status}`) })}{" "}
                <Link href={`/terminarz/${booking.id}` as Route} className="font-semibold text-ink underline underline-offset-4">{t("openBooking")}</Link>
              </p>
            )}

            {r.outcome === "arrived" && r.payload.visitId && (
              <Link href={`/wizyty/${r.payload.visitId}` as Route} className={buttonClass("secondary")}>{t("openVisit")}</Link>
            )}

            {/* Checked in without the date (early, or the date wasn't picked at check-in): link the two. */}
            {confirmed && inside && (
              <Card className="border-warning/60">
                <h2 className="heading mb-1 text-lg">{t("carInsideTitle")}</h2>
                <p className="mb-3 text-[15px] text-muted">{t("carInsideLead", { number: inside.number ?? "" })}</p>
                <ActionForm action={linkRequestAction} submitLabel={t("linkToVisit")} variant="primary">
                  <input type="hidden" name="id" value={r.id} />
                </ActionForm>
              </Card>
            )}

            {confirmed && (
              <>
                <Card>
                  <h2 className="heading mb-3 text-lg">{t("moveTitle")}</h2>
                  <ActionForm action={confirmAction} submitLabel={t("move")} variant="primary">
                    <input type="hidden" name="id" value={r.id} />
                    {dateFields("move-", ahead ? warsawDay(r.appointmentAt!) : tomorrow, warsawClock(r.appointmentAt!))}
                    <p className="text-[15px] text-muted">{t("moveHint")}</p>
                  </ActionForm>
                </Card>
                <Card>
                  <h2 className="heading mb-3 text-lg">{t("cancelDateTitle")}</h2>
                  <ActionForm action={cancelDateAction} submitLabel={t("cancelDate")} variant="ghost" confirm={t("cancelDateConfirm")}>
                    <input type="hidden" name="id" value={r.id} />
                    <Field id="reason" name="reason" label={t("cancelDateReason")} />
                    {ahead ? (
                      <Toggle id="notify" name="notify" label={t("cancelDateNotify")} hint={t("cancelDateNotifyHint")} defaultChecked />
                    ) : (
                      <p className="text-[15px] text-muted">{t("cancelDatePast")}</p>
                    )}
                  </ActionForm>
                </Card>
              </>
            )}

            {cancelled && r.vehicleId && (
              <Card>
                <h2 className="heading mb-3 text-lg">{t("confirmAgainTitle")}</h2>
                <ActionForm action={confirmAction} submitLabel={t("confirm")} variant="primary">
                  <input type="hidden" name="id" value={r.id} />
                  {dateFields("", firstSlot < today ? tomorrow : firstSlot, firstTime)}
                  <p className="text-[15px] text-muted">{t("confirmHint")}</p>
                </ActionForm>
              </Card>
            )}
          </>
        ) : (
          <>
            {reopened && <Notice tone="warning">{t("reopenedNote", { date: formatDateTime(r.appointmentAt!) })}</Notice>}
            <Card>
              <ActionForm action={assignAction} submitLabel={t("assign")}>
                <input type="hidden" name="kind" value="request" />
                <input type="hidden" name="id" value={r.id} />
                <Select id="employeeId" name="employeeId" label={t("assignedTo")} hint={t("assignedToHint")} defaultValue={r.assignedTo ?? ""}>
                  <option value="">{t("nobody")}</option>
                  {staff.map((s) => (
                    <option key={s.id} value={s.id}>{`${s.firstName} ${s.lastName}`.trim()}</option>
                  ))}
                </Select>
              </ActionForm>
            </Card>

            {r.type === "appointment" && (
              <Card>
                <h2 className="heading mb-3 text-lg">{t("confirmTitle")}</h2>
                <ActionForm action={confirmAction} submitLabel={t("confirm")} variant="primary">
                  <input type="hidden" name="id" value={r.id} />
                  {dateFields("", firstSlot, firstTime)}
                  <p className="text-[15px] text-muted">{t("confirmHint")}</p>
                </ActionForm>
              </Card>
            )}

            {r.type === "question" && (
              <Card>
                <h2 className="heading mb-3 text-lg">{t("answerTitle")}</h2>
                <ActionForm action={answerAction} submitLabel={t("answer")} variant="primary">
                  <input type="hidden" name="id" value={r.id} />
                  <TextArea id="answer" name="answer" label={t("answerLabel")} rows={4} />
                </ActionForm>
              </Card>
            )}

            <Card>
              <ActionForm action={closeRequestAction} submitLabel={t("close")} variant="ghost">
                <input type="hidden" name="id" value={r.id} />
                <Field id="outcome" name="outcome" label={t("outcomeLabel")} hint={r.type === "done_elsewhere" ? t("doneElsewhereHint") : r.type === "deletion" ? t("deletionHint") : undefined} />
              </ActionForm>
            </Card>
          </>
        )}
      </div>
    </Page>
  );
}
