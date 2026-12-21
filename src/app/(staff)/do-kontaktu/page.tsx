import type { Metadata, Route } from "next";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { ActionForm } from "@/components/ui/action-form";
import { buttonClass } from "@/components/ui/button-styles";
import { Field, Select } from "@/components/ui/field";
import { ChevronRightIcon } from "@/components/ui/icons";
import { Card, EmptyState, Page, ScreenHeader } from "@/components/ui/layout";
import { Tabs } from "@/components/ui/tabs";
import { formatDate, formatDateTime, formatKm } from "@/lib/format";
import { describeJob } from "@/lib/booking";
import { formatPhone } from "@/lib/identity";
import { vehicleLabel } from "@/lib/vehicle";
import { requireOfficeView } from "@/server/auth/next";
import { callList, confirmedDates, openRequests, problems, type CallRow } from "@/server/requests/queries";
import { staffDirectory } from "@/server/visits/queries";
import { assignAction, dismissAction, handledAction, logContactAction, snoozeAction } from "./actions";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("staff.toContact");
  return { title: t("title") };
}

const TABS = ["telefony", "prosby", "problemy"] as const;
type Tab = (typeof TABS)[number];
const day = (d: string) => d.split("-").reverse().join(".");

/**
 * Do kontaktu (spec §5, §9): the call list (due and overdue reminders, VIP
 * calls first, urgent recommendations), customer requests (and the dates
 * confirmed on them, to move or cancel), failed messages and bounced invites.
 * Rows can be assigned and closed with an outcome.
 */
export default async function ToContactPage({ searchParams }: PageProps<"/do-kontaktu">) {
  const actor = await requireOfficeView();
  const sp = await searchParams;
  const tab: Tab = TABS.includes(sp.tab as Tab) ? (sp.tab as Tab) : "telefony";
  const mine = sp.moje === "1";
  // Telefony: "Do zadzwonienia" (default) or "Zaplanowane" — call-backs set for later and snoozed rows.
  const scheduled = tab === "telefony" && sp.widok === "zaplanowane";
  const t = await getTranslations("staff.toContact");
  const tl = await getTranslations("labels");
  const ts = await getTranslations("bookingServices");
  const td = await getTranslations("deliveryErrors");
  const [calls, later, requests, issues, staff, dates] = await Promise.all([
    callList(actor, { mine }),
    tab === "telefony" ? callList(actor, { mine, scheduled: true }) : Promise.resolve([] as CallRow[]),
    openRequests(actor, { mine }),
    problems(actor),
    staffDirectory(),
    tab === "prosby" ? confirmedDates(actor, { mine }) : Promise.resolve([]),
  ]);
  const nameOf = (id: string | null) => staff.find((s) => s.id === id)?.firstName ?? null;
  // One half of a two-way switch.
  const segment = (active: boolean) =>
    `inline-flex min-h-touch items-center px-4 text-[15px] font-semibold transition-colors ${active ? "bg-red/15 text-ink" : "text-muted hover:text-ink"}`;
  const tabQuery = tab !== "telefony" ? `tab=${tab}` : scheduled ? "widok=zaplanowane" : "";
  const mineToggle = `/do-kontaktu${mine ? (tabQuery ? `?${tabQuery}` : "") : `?${tabQuery ? `${tabQuery}&` : ""}moje=1`}`;

  return (
    <Page>
      <ScreenHeader
        title={t("title")}
        action={
          <Link href={mineToggle as Route} aria-pressed={mine} className={`flex min-h-touch items-center rounded-full border px-4 font-semibold ${mine ? "border-red bg-red/15" : "border-line"}`}>
            {t("mine")}
          </Link>
        }
      />
      <Tabs
        current={tab}
        items={[
          { key: "telefony", label: t("tabCalls"), href: `/do-kontaktu${mine ? "?moje=1" : ""}`, count: calls.length },
          { key: "prosby", label: t("tabRequests"), href: `/do-kontaktu?tab=prosby${mine ? "&moje=1" : ""}`, count: requests.length },
          { key: "problemy", label: t("tabProblems"), href: "/do-kontaktu?tab=problemy", count: issues.failed.length + issues.bounced.length },
        ]}
      />

      {tab === "telefony" && (
        <div className="mb-4 inline-flex overflow-hidden rounded-full border border-line" role="group" aria-label={t("tabCalls")}>
          <Link href={(mine ? "/do-kontaktu?moje=1" : "/do-kontaktu") as Route} aria-current={!scheduled ? "page" : undefined} className={segment(!scheduled)}>
            {t("callsNow")} <span className="ml-2 rounded-full bg-bg3 px-1.5 text-[12px]">{calls.length}</span>
          </Link>
          <Link
            href={`/do-kontaktu?widok=zaplanowane${mine ? "&moje=1" : ""}` as Route}
            aria-current={scheduled ? "page" : undefined}
            className={`${segment(scheduled)} border-l border-line`}
          >
            {t("callsScheduled")} <span className="ml-2 rounded-full bg-bg3 px-1.5 text-[12px]">{later.length}</span>
          </Link>
        </div>
      )}

      {tab === "telefony" &&
        !scheduled &&
        (calls.length === 0 ? (
          <EmptyState>{t("callsEmpty")}</EmptyState>
        ) : (
          <ul className="space-y-3">
            {calls.map((row) => (
              <CallCard key={`${row.kind}-${row.id}`} row={row} staff={staff} assigned={nameOf(row.assignedTo)} />
            ))}
          </ul>
        ))}

      {scheduled && (
        <>
          <p className="mb-3 text-[15px] text-muted">{t("scheduledHint")}</p>
          {later.length === 0 ? (
            <EmptyState>{t("scheduledEmpty")}</EmptyState>
          ) : (
            <ul className="space-y-3">
              {later.map((row) => (
                <CallCard key={`${row.kind}-${row.id}`} row={row} staff={staff} assigned={nameOf(row.assignedTo)} />
              ))}
            </ul>
          )}
        </>
      )}

      {tab === "prosby" && (
        <div className="space-y-8">
          {requests.length === 0 ? (
            <EmptyState>{t("requestsEmpty")}</EmptyState>
          ) : (
            <ul className="divide-y divide-line border-y border-line">
              {requests.map(({ request: r, customer, vehicle }) => (
                <li key={r.id}>
                  <Link href={`/do-kontaktu/prosby/${r.id}` as Route} className="flex min-h-touch items-center justify-between gap-3 py-3 hover:text-red2">
                    <span className="min-w-0">
                      <span className="label block text-muted">
                        {t(`types.${r.type}`)} · {formatDateTime(r.createdAt)}
                        {r.assignedTo ? ` · ${nameOf(r.assignedTo)}` : ""}
                      </span>
                      <span className="block font-bold">{`${customer.firstName} ${customer.lastName}`.trim()}</span>
                      {/* A confirmed date the customer asked to move. */}
                      {r.type === "appointment" && r.appointmentAt && <span className="block text-[15px] font-semibold text-warning">{t("reopenedShort")}</span>}
                      <span className="block truncate text-[15px] text-muted">
                        {[
                          vehicle?.make ? `${vehicle.make} ${vehicle.model}` : null,
                          describeJob(r.payload.services ?? [], r.payload.what, (k) => ts(k)) || r.payload.question || (r.type === "quote" ? r.payload.note : null),
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      </span>
                    </span>
                    <ChevronRightIcon className="shrink-0 text-muted" />
                  </Link>
                </li>
              ))}
            </ul>
          )}

          {dates.length > 0 && (
            <section>
              <h2 className="label mb-1 text-muted">{t("datesTitle")}</h2>
              <p className="mb-2 text-[15px] text-muted">{t("datesHint")}</p>
              <ul className="divide-y divide-line border-y border-line">
                {dates.map(({ request: r, customer, vehicle, at, missed }) => (
                  <li key={r.id}>
                    <Link href={`/do-kontaktu/prosby/${r.id}` as Route} className="flex min-h-touch items-center justify-between gap-3 py-3 hover:text-red2">
                      <span className="min-w-0">
                        <span className={`label block ${missed ? "text-danger" : "text-muted"}`}>
                          {formatDateTime(at)}
                          {missed ? ` · ${t("missedDate")}` : ""}
                          {r.assignedTo ? ` · ${nameOf(r.assignedTo)}` : ""}
                        </span>
                        <span className="block font-bold">{`${customer.firstName} ${customer.lastName}`.trim()}</span>
                        <span className="block truncate text-[15px] text-muted">
                          {[vehicleLabel(vehicle), vehicle.plate, describeJob(r.payload.services ?? [], r.payload.what, (k) => ts(k))].filter(Boolean).join(" · ")}
                        </span>
                        {r.payload.proposal && !missed && (
                          <span className={`block text-[15px] font-semibold ${r.payload.proposal.acceptedAt ? "text-success" : "text-warning"}`}>
                            {r.payload.proposal.acceptedAt ? t("proposalAcceptedShort") : t("proposalWaitingShort")}
                          </span>
                        )}
                      </span>
                      <ChevronRightIcon className="shrink-0 text-muted" />
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      )}

      {tab === "problemy" && (
        <div className="space-y-6">
          {issues.failed.length === 0 && issues.bounced.length === 0 && <EmptyState>{t("problemsEmpty")}</EmptyState>}
          {issues.bounced.length > 0 && (
            <section>
              <h2 className="label mb-2 text-muted">{t("bounced")}</h2>
              <ul className="space-y-3">
                {issues.bounced.map((b) => (
                  <Card as="li" key={b.id}>
                    <p className="font-bold">{`${b.firstName} ${b.lastName}`.trim()}</p>
                    <p className="text-[15px] text-muted">{[b.email, b.phone ? formatPhone(b.phone) : null].filter(Boolean).join(" · ")}</p>
                    <Link href={`/klienci/${b.id}` as Route} className={`${buttonClass("secondary")} mt-3`}>{t("fixInvite")}</Link>
                  </Card>
                ))}
              </ul>
            </section>
          )}
          {issues.failed.length > 0 && (
            <section>
              <h2 className="label mb-2 text-muted">{t("failed")}</h2>
              <ul className="space-y-3">
                {issues.failed.map((m) => (
                  <Card as="li" key={m.id}>
                    <p className="label mb-1 text-muted">{[tl(`channels.${m.channel}`), m.label, formatDateTime(m.at)].filter(Boolean).join(" · ")}</p>
                    <p className="font-semibold">{m.customer ? `${m.customer.firstName} ${m.customer.lastName}`.trim() : m.to}</p>
                    {m.error && <p className="text-[15px] text-danger">{td.has(m.error) ? td(m.error) : m.error}</p>}
                    {m.body && <p className="mt-1 line-clamp-2 text-[15px] text-muted">{m.body}</p>}
                    <div className="mt-3 flex flex-wrap gap-2">
                      {m.customer?.role === "customer" && (
                        <Link href={`/klienci/${m.customer.id}` as Route} className={buttonClass("secondary")}>{t("openCustomer")}</Link>
                      )}
                      <ActionForm action={handledAction} submitLabel={t("markHandled")} variant="ghost" block={false} className="inline-block">
                        <input type="hidden" name="messageId" value={m.id} />
                      </ActionForm>
                    </div>
                  </Card>
                ))}
              </ul>
            </section>
          )}
        </div>
      )}
    </Page>
  );
}

async function CallCard({ row, staff, assigned }: { row: CallRow; staff: { id: string; firstName: string; lastName: string }[]; assigned: string | null }) {
  const t = await getTranslations("staff.toContact");
  const tc = await getTranslations("consents");
  const due = [row.due ? day(row.due) : null, row.dueKm != null ? formatKm(row.dueKm) : null].filter(Boolean).join(" · ");
  return (
    <Card as="li" className={row.state === "overdue" ? "border-danger/50" : row.vipCall ? "border-red/60" : ""}>
      {row.scheduledOn && <p className="mb-1 font-bold text-warning">{t("scheduledOn", { date: day(row.scheduledOn) })}</p>}
      <p className="label mb-1 flex flex-wrap gap-x-2 text-muted">
        {row.vip && <span className="font-bold text-red2">VIP</span>}
        <span className={row.state === "overdue" ? "text-danger" : ""}>{t(`states.${row.state}`)}</span>
        {due && <span>· {due}</span>}
        {assigned && <span>· {assigned}</span>}
      </p>
      <p className="text-lg font-bold">{row.title}</p>
      <p>
        <Link href={`/klienci/${row.customer.id}` as Route} className="font-semibold underline underline-offset-4">{row.customer.name}</Link>
        {" · "}
        <Link href={`/pojazdy/${row.vehicle.id}` as Route} className="underline underline-offset-4">{row.vehicle.label}</Link>
        {row.vehicle.plate ? ` · ${row.vehicle.plate}` : ""}
      </p>
      {row.vipCall && <p className="mt-1 text-[15px] font-semibold text-red2">{t("vipCall")}</p>}
      {row.skippedReason && <p className="mt-1 text-[15px] text-warning">{t(`skipped.${row.skippedReason}`)}</p>}
      <p className="mt-1 text-[13px] text-muted">
        {(["service_reminders", "marketing_sms", "marketing_email"] as const).map((k) => `${tc(`${k}.label`)}: ${row.consents[k] ? t("yes") : t("no")}`).join(" · ")}
      </p>
      {row.lastContact && (
        <p className="mt-1 text-[13px] text-muted">
          {t("lastContact", { outcome: t(`outcomes.${row.lastContact.outcome}`), who: row.lastContact.employee, date: formatDate(row.lastContact.at) })}
          {row.lastContact.note ? ` — ${row.lastContact.note}` : ""}
        </p>
      )}
      <div className="mt-3 grid grid-cols-2 gap-2">
        {row.customer.phone ? <a href={`tel:${row.customer.phone}`} className={buttonClass("primary")}>{t("call")}</a> : <span />}
        <Link href={`/klienci/${row.customer.id}/sms?auto=${row.vehicle.id}` as Route} className={buttonClass("secondary")}>{t("sms")}</Link>
      </div>
      <details className="mt-3">
        <summary className="min-h-touch cursor-pointer content-center font-semibold">{t("logOutcome")}</summary>
        <div className="mt-2 space-y-4">
          <ActionForm action={logContactAction} submitLabel={t("save")} variant="primary">
            <input type="hidden" name="customerId" value={row.customer.id} />
            <input type="hidden" name={row.kind === "reminder" ? "reminderId" : "recommendationId"} value={row.id} />
            <Select id={`outcome-${row.id}`} name="outcome" label={t("outcome")} defaultValue="booked">
              {(["booked", "call_back", "no_answer", "declined"] as const).map((o) => (
                <option key={o} value={o}>{t(`outcomes.${o}`)}</option>
              ))}
            </Select>
            <Field id={`callback-${row.id}`} name="callbackOn" type="date" label={t("callbackOn")} hint={t("callbackHint")} />
            <Field id={`note-${row.id}`} name="note" label={t("note")} hint={t("noteHint")} />
          </ActionForm>
          <ActionForm action={assignAction} submitLabel={t("assign")}>
            <input type="hidden" name="kind" value={row.kind} />
            <input type="hidden" name="id" value={row.id} />
            <Select id={`assign-${row.id}`} name="employeeId" label={t("assignedTo")} defaultValue={row.assignedTo ?? ""}>
              <option value="">{t("nobody")}</option>
              {staff.map((s) => (
                <option key={s.id} value={s.id}>{`${s.firstName} ${s.lastName}`.trim()}</option>
              ))}
            </Select>
          </ActionForm>
          {row.kind === "reminder" && (
            <>
              <ActionForm action={snoozeAction} submitLabel={t("snooze")}>
                <input type="hidden" name="reminderId" value={row.id} />
              </ActionForm>
              <ActionForm action={dismissAction} submitLabel={t("dismiss")} variant="ghost">
                <input type="hidden" name="reminderId" value={row.id} />
                <Field id={`reason-${row.id}`} name="reason" label={t("dismissReason")} />
              </ActionForm>
            </>
          )}
        </div>
      </details>
    </Card>
  );
}
