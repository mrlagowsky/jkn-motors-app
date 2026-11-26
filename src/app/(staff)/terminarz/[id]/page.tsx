import type { Metadata, Route } from "next";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { ActionForm } from "@/components/ui/action-form";
import { ButtonLink } from "@/components/ui/button";
import { Field, Select } from "@/components/ui/field";
import { Card, Collapsible, Notice, Page, ScreenHeader } from "@/components/ui/layout";
import { describeJob, dropOffHours } from "@/lib/booking";
import { warsawDay } from "@/lib/calendar";
import { formatDateTime, formatDayLong, formatHour } from "@/lib/format";
import { formatPhone } from "@/lib/identity";
import { requireOfficeView } from "@/server/auth/next";
import { activeVisitOfVehicle, appointmentForStaff, arrivalLabel } from "@/server/booking/service";
import { now } from "@/server/clock";
import { isDomainError } from "@/server/errors";
import { linkBookingAction, moveBayAction, noShowAction, staffCancelAction, staffRescheduleAction } from "../actions";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("booking");
  return { title: t("detailTitle") };
}

/** One booking (US-S01): who, when, which bay; check the car in, move it, mark a no-show or cancel. */
export default async function BookingPage({ params }: PageProps<"/terminarz/[id]">) {
  const actor = await requireOfficeView();
  const { id } = await params;
  let row;
  try {
    row = await appointmentForStaff(actor, id);
  } catch (err) {
    if (isDomainError(err) && err.code === "not_found") notFound();
    throw err;
  }
  const t = await getTranslations("booking");
  const ts = await getTranslations("bookingServices");
  const a = row.appointment;
  const when = `${formatDayLong(a.day)}, ${a.arrivalTime ? t("atHour", { time: formatHour(a.arrivalTime) }) : t("anyHourLong", { hours: arrivalLabel(row.config, null) })}`;
  const job = describeJob(a.services, a.what, (k) => ts(k));
  const scheduled = a.status === "scheduled";
  // Already in the workshop (checked in without this booking): link the two instead of a second check-in.
  const inside = scheduled ? await activeVisitOfVehicle(a.vehicleId) : null;
  const bayOptions = (
    <>
      {row.bays.map((b) => (
        <option key={b.id} value={b.id}>{b.name}</option>
      ))}
      <option value="none">{t("noBay")}</option>
    </>
  );

  return (
    <Page narrow>
      <ScreenHeader eyebrow={`${t(`status_${a.status}`)} · ${t(`source_${a.source}`)}`} title={`${row.make} ${row.model}`} />
      <div className="space-y-6">
        <Card>
          <dl className="space-y-3">
            <div>
              <dt className="label text-muted">{t("when")}</dt>
              <dd className="text-lg font-semibold">{when}</dd>
              {(a.endDay !== a.day || a.endPart !== a.part) && (
                <dd className="text-muted">{t("untilLine", { when: `${formatDayLong(a.endDay)}, ${t(a.endPart).toLowerCase()}` })}</dd>
              )}
            </div>
            <div>
              <dt className="label text-muted">{t("bay")}</dt>
              <dd>{row.bayName ?? t("noBay")}</dd>
            </div>
            <div>
              <dt className="label text-muted">{t("customer")}</dt>
              <dd>
                <Link href={`/klienci/${a.customerId}` as Route} className="font-semibold underline underline-offset-4">{`${row.customerFirst} ${row.customerLast}`.trim()}</Link>
                {row.customerPhone && (
                  <>
                    {" · "}
                    <a href={`tel:${row.customerPhone}`} className="underline underline-offset-4">{formatPhone(row.customerPhone)}</a>
                  </>
                )}
              </dd>
            </div>
            <div>
              <dt className="label text-muted">{t("car")}</dt>
              <dd>
                <Link href={`/pojazdy/${a.vehicleId}` as Route} className="underline underline-offset-4">{`${row.make} ${row.model}`}{row.plate ? ` · ${row.plate}` : ""}</Link>
              </dd>
            </div>
            <div>
              <dt className="label text-muted">{t("what")}</dt>
              <dd className="whitespace-pre-line">{job || "—"}</dd>
            </div>
            {a.note && (
              <div>
                <dt className="label text-muted">{t("note")}</dt>
                <dd className="whitespace-pre-line">{a.note}</dd>
              </div>
            )}
            {a.status === "cancelled" && (
              <div>
                <dt className="label text-muted">{t("cancelledAt")}</dt>
                <dd>{formatDateTime(a.cancelledAt)}{a.cancelReason ? ` · ${a.cancelReason}` : ""}</dd>
              </div>
            )}
          </dl>
          {inside ? (
            <div className="mt-4 space-y-3">
              <Notice tone="warning">{t("carInside", { number: inside.number ?? "" })}</Notice>
              <ActionForm action={linkBookingAction} submitLabel={t("linkToVisit", { number: inside.number ?? "" })} variant="primary">
                <input type="hidden" name="id" value={a.id} />
              </ActionForm>
              <div className="flex flex-wrap gap-2">
                <ButtonLink href={`/wizyty/${inside.id}` as Route} variant="secondary">{t("openVisit")}</ButtonLink>
                <ButtonLink href={`/terminarz?dzien=${a.day}` as Route} variant="secondary">{t("backToDay")}</ButtonLink>
              </div>
            </div>
          ) : (
            <div className="mt-4 flex flex-wrap gap-2">
              {scheduled && <ButtonLink href={`/pojazdy/${a.vehicleId}/nowa-wizyta?rezerwacja=${a.id}` as Route}>{t("checkInNow")}</ButtonLink>}
              {a.visitId && <ButtonLink href={`/wizyty/${a.visitId}` as Route}>{t("openVisit")}</ButtonLink>}
              <ButtonLink href={`/terminarz?dzien=${a.day}` as Route} variant="secondary">{t("backToDay")}</ButtonLink>
            </div>
          )}
        </Card>

        {!row.config.enabled && scheduled && <Notice tone="info">{t("disabled")}</Notice>}

        {scheduled && row.config.enabled && (
          <Card>
            <Collapsible open={false} label={t("rescheduleTitle")}>
              <ActionForm action={staffRescheduleAction} submitLabel={t("rescheduleSubmit")}>
                <input type="hidden" name="id" value={a.id} />
                <div className="grid grid-cols-[1fr_auto] gap-2">
                  <Field id="day" name="day" type="date" min={warsawDay(now())} label={t("day")} defaultValue={a.day} />
                  <Select id="time" name="time" label={t("hour")} defaultValue={a.arrivalTime ?? ""}>
                    <option value="">{t("anyHour", { from: formatHour(row.config.openFrom), to: formatHour(row.config.openTo) })}</option>
                    {dropOffHours(row.config.openFrom, row.config.openTo).map((h) => (
                      <option key={h} value={h}>{formatHour(h)}</option>
                    ))}
                  </Select>
                </div>
                <Select id="bay" name="bay" label={t("bayChoice")} defaultValue="auto">
                  <option value="auto">{t("bayAuto")}</option>
                  {bayOptions}
                </Select>
                <p className="text-[15px] text-muted">{t("rescheduleHint")}</p>
              </ActionForm>
            </Collapsible>
          </Card>
        )}

        {(scheduled || a.status === "checked_in") && (
          <Card>
            <Collapsible open={false} label={t("moveTitle")}>
              <ActionForm action={moveBayAction} submitLabel={t("moveSubmit")}>
                <input type="hidden" name="id" value={a.id} />
                <Select id="move-bay" name="bay" label={t("bay")} defaultValue={a.bayId ?? "none"}>
                  {bayOptions}
                </Select>
              </ActionForm>
            </Collapsible>
          </Card>
        )}

        {scheduled && (
          <Card>
            <div className="space-y-4">
              {a.day <= warsawDay(now()) && (
                <ActionForm action={noShowAction} submitLabel={t("noShow")} confirm={t("noShowConfirm")}>
                  <input type="hidden" name="id" value={a.id} />
                </ActionForm>
              )}
              <Collapsible open={false} label={t("cancelTitle")}>
                <ActionForm action={staffCancelAction} submitLabel={t("cancelSubmit")} variant="danger" confirm={t("cancelConfirm")}>
                  <input type="hidden" name="id" value={a.id} />
                  <Field id="reason" name="reason" label={t("cancelReason")} />
                </ActionForm>
              </Collapsible>
            </div>
          </Card>
        )}
      </div>
    </Page>
  );
}
