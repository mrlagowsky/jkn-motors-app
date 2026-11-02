import type { Metadata, Route } from "next";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { ActionForm } from "@/components/ui/action-form";
import { buttonClass } from "@/components/ui/button-styles";
import { Field, Select, TextArea } from "@/components/ui/field";
import { Card, Notice, Page, ScreenHeader } from "@/components/ui/layout";
import { addDaysToDay, warsawDay } from "@/lib/calendar";
import { formatDateTime, formatHour } from "@/lib/format";
import { formatPhone } from "@/lib/identity";
import { describeJob } from "@/lib/booking";
import { vehicleLabel } from "@/lib/vehicle";
import { requireStaff } from "@/server/auth/next";
import { now } from "@/server/clock";
import { isDomainError } from "@/server/errors";
import { getRequestForStaff } from "@/server/requests/service";
import { staffDirectory } from "@/server/visits/queries";
import { answerAction, assignAction, closeRequestAction, confirmAction } from "../../actions";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("staff.toContact");
  return { title: t("requestTitle") };
}

const day = (d: string) => d.split("-").reverse().join(".");

/** One customer request (spec §9): assign, confirm a date, answer, close with an outcome. */
export default async function RequestPage({ params }: PageProps<"/do-kontaktu/prosby/[id]">) {
  const actor = await requireStaff();
  const { id } = await params;
  let data;
  try {
    data = await getRequestForStaff(actor, id);
  } catch (err) {
    if (isDomainError(err) && err.code === "not_found") notFound();
    throw err;
  }
  const t = await getTranslations("staff.toContact");
  const ts = await getTranslations("bookingServices");
  const staff = await staffDirectory();
  const { request: r, customer, vehicle } = data;
  const closed = r.status === "closed";
  const firstSlot = r.payload.slots?.[0]?.date ?? addDaysToDay(warsawDay(now()), 1);

  return (
    <Page narrow>
      <ScreenHeader eyebrow={`${t(`types.${r.type}`)} · ${formatDateTime(r.createdAt)}`} title={`${customer.firstName} ${customer.lastName}`.trim()} />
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
          <Notice tone="success">
            {/* "booked" and "answered" are set by the app; any other outcome is staff's own words. */}
            {t("closedNote", { outcome: r.outcome === "booked" || r.outcome === "answered" ? t(`outcome_${r.outcome}`) : (r.outcome ?? "") })}
            {r.appointmentAt ? ` · ${formatDateTime(r.appointmentAt)}` : ""}
          </Notice>
        ) : (
          <>
            <Card>
              <ActionForm action={assignAction} submitLabel={t("assign")}>
                <input type="hidden" name="kind" value="request" />
                <input type="hidden" name="id" value={r.id} />
                <Select id="employeeId" name="employeeId" label={t("assignedTo")} defaultValue={r.assignedTo ?? ""}>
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
                  <div className="grid grid-cols-[1fr_auto] gap-2">
                    <Field id="day" name="day" type="date" label={t("day")} defaultValue={firstSlot} />
                    <Field id="time" name="time" type="time" label={t("time")} defaultValue={r.payload.slots?.[0]?.time ?? (r.payload.slots?.[0]?.part === "afternoon" ? "13:00" : "09:00")} />
                  </div>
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
