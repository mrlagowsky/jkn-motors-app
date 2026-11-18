/* eslint-disable @next/next/no-img-element -- signed private media URLs */
import type { Metadata, Route } from "next";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { Eyebrow } from "@/components/brand/speed-lines";
import { Gallery } from "@/components/media/gallery";
import { MediaUploader } from "@/components/media/uploader";
import { ActionForm } from "@/components/ui/action-form";
import { buttonClass } from "@/components/ui/button-styles";
import { Checkbox, Field, Select, TextArea, Toggle } from "@/components/ui/field";
import { Card, Collapsible, EmptyState, Notice, Page } from "@/components/ui/layout";
import { StatusChip, staffStatusLabel } from "@/components/ui/status";
import { Tabs } from "@/components/ui/tabs";
import { formatDate, formatDateTime, formatKm, formatMoney, formatTime } from "@/lib/format";
import { requireStaff } from "@/server/auth/next";
import { hasCapability } from "@/server/authz/capabilities";
import { isDomainError } from "@/server/errors";
import { quotesForStaff } from "@/server/quotes/service";
import { getSettings } from "@/server/settings/service";
import { activeVisitsByVehicle } from "@/server/vehicles/service";
import { quickAddActions } from "@/server/visits/items";
import { getVisitForStaff, staffDirectory } from "@/server/visits/queries";
import { FLOW_ONLY_STATUSES, TRANSITIONS, type VisitStatus } from "@/server/visits/rules";
import {
  closeBackfillAction,
  deleteItemAction,
  deleteMediaAction,
  detailsAction,
  handoverAction,
  intakeAction,
  mediaFlagsAction,
  noVideoReasonAction,
  overrideAction,
  qualityCheckAction,
  scopeAction,
} from "./actions";
import { DiagnosisVideo } from "./diagnosis-video";
import { QuotePanel } from "./quote-panel";
import { StatusChanger, type NextStep } from "./status-changer";
import { UpdateComposer } from "./update-composer";

const TABS = ["przeglad", "pozycje", "media", "aktualnosci", "kontrola"] as const;
type Tab = (typeof TABS)[number];
const TAB_KEYS: Record<Tab, string> = { przeglad: "overview", pozycje: "items", media: "media", aktualnosci: "updates", kontrola: "control" };

const STAGE_FOR_STATUS: Record<string, "intake" | "diagnosis" | "in_progress" | "done"> = {
  checked_in: "intake",
  diagnosing: "diagnosis",
  quality_check: "done",
  ready: "done",
};

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("visit");
  return { title: t("tabs.overview") };
}

export default async function VisitPage({ params, searchParams }: PageProps<"/wizyty/[id]">) {
  const actor = await requireStaff();
  const { id } = await params;
  const sp = await searchParams;
  const tab: Tab = TABS.includes(sp.tab as Tab) ? (sp.tab as Tab) : "przeglad";
  let data;
  try {
    data = await getVisitForStaff(actor, id);
  } catch (err) {
    if (isDomainError(err) && err.code === "not_found") notFound();
    throw err;
  }
  const t = await getTranslations("visit");
  const tl = await getTranslations("labels");
  const tc = await getTranslations("common");
  const tm = await getTranslations("media");
  const tvp = await getTranslations("vehiclePage");
  const tvf = await getTranslations("vehicleForm");
  const { visit, vehicle, customer, profile, items, totals, canSeeCosts, changes, media, updates, recommendations, names } = data;
  const [checklists, mediaSettings, staff, quick] = await Promise.all([
    getSettings("checklists"),
    getSettings("media"),
    staffDirectory(),
    tab === "pozycje" ? quickAddActions() : Promise.resolve([]),
  ]);
  const locked = !!visit.lockedAt;
  const canEditClosed = hasCapability(actor.user, "records.edit_closed");
  const editable = !locked || canEditClosed;
  const nameOf = (uid: string | null | undefined) => (uid ? `${names.get(uid)?.firstName ?? ""} ${names.get(uid)?.lastName ?? ""}`.trim() : "");
  const stageLabel = (s: string | null) =>
    !s ? null : s.startsWith("renovation:") ? tl(`renovationSteps.${s.slice(11)}` as "renovationSteps.inspection") : tl(`stages.${s}` as "stages.done");
  const targets = locked || visit.isBackfill ? [] : TRANSITIONS[visit.status as VisitStatus].filter((s) => !FLOW_ONLY_STATUSES.includes(s));
  // Quotes (phase 3): what waits for the customer, and what can be sent next.
  const tq = await getTranslations("quotes");
  const quoteData = await quotesForStaff(actor, visit.id);
  const openQuotes = quoteData.quotes.filter((q) => q.status === "sent");
  const openInitial = openQuotes.find((q) => q.type === "initial");
  const lockedItemIds = new Set(openQuotes.flatMap((q) => q.lines.map((l) => l.itemId)));
  const canSendInitial = !locked && !visit.isBackfill && !visit.scopeApproval && ["checked_in", "diagnosing", "on_hold", "quote_pending"].includes(visit.status);
  const canSendAdditional = !locked && !!visit.scopeApproval && ["in_progress", "waiting_parts", "on_hold"].includes(visit.status);
  // Forward steps with their own form: finishing goes through the quality check (R4), handing over through R6.
  const tStatus = await getTranslations("statuses");
  const moveTo = (s: string) => t("moveTo", { status: staffStatusLabel(tStatus, s) });
  const closed = visit.status === "delivered" || visit.status === "cancelled";
  const otherActive = closed ? (await activeVisitsByVehicle([vehicle.id])).get(vehicle.id) : undefined;
  const next: NextStep[] = visit.isBackfill
    ? []
    : canSendInitial && !openInitial && quoteData.next.initial.lines.length > 0
      ? [{ label: tq("nextSend"), href: `/wizyty/${visit.id}?tab=pozycje#wycena`, hint: tq("nextSendHint") }]
      : visit.status === "quality_check"
      ? [{ label: moveTo("ready"), href: `/wizyty/${visit.id}?tab=kontrola#kontrola-jakosci`, hint: t("finishHint") }]
      : visit.status === "ready"
        ? [{ label: moveTo("delivered"), href: `/wizyty/${visit.id}?tab=kontrola#wydanie`, hint: t("handoverHint") }]
        : closed && !otherActive
          ? [{ label: t("checkInAgain"), href: `/pojazdy/${vehicle.id}/nowa-wizyta` }]
          : [];
  const visitRecs = recommendations.filter((r) => r.visitId === visit.id);
  const hasDiagnosisVideo = media.some((m) => m.type === "video" && m.stage === "diagnosis" && m.status !== "failed");
  const intakeDone = checklists.intake.every((i) => visit.intakeChecklist?.checked.includes(i));
  // Recording is offered while the car is in for diagnosis — and later, if it went on hold after a diagnosis
  // without the video or a reason (R3 still blocks the repair); afterwards the card only says how R3 was met.
  const diagnosed = changes.some((c) => c.to === "diagnosing");
  const r3Missing = diagnosed && !hasDiagnosisVideo && !visit.diagnosisNoVideoReason;
  const diagnosisOpen = !visit.isBackfill && !locked && (visit.status === "checked_in" || visit.status === "diagnosing" || r3Missing);
  const diagnosisDone = !diagnosisOpen && diagnosed && (hasDiagnosisVideo || !!visit.diagnosisNoVideoReason);
  const reason = locked && canEditClosed ? <Field id="editReason" name="editReason" label={t("editReason")} /> : null;

  return (
    <Page>
      <header className="mb-5 space-y-2">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <p className="eyebrow">{visit.number}</p>
          <StatusChip status={visit.status} />
          {profile.vip && <span className="rounded border border-red px-1.5 text-[12px] font-bold text-red2">{tl("vip")}</span>}
        </div>
        <h1 className="display text-[clamp(1.8rem,8vw,2.6rem)]">
          {vehicle.make} {vehicle.model}
        </h1>
        <p className="text-muted">
          <Link href={`/pojazdy/${vehicle.id}` as Route} className="underline underline-offset-4">{t("openVehicle")}</Link>
          {" · "}
          <Link href={`/klienci/${customer.id}` as Route} className="underline underline-offset-4">
            {customer.firstName} {customer.lastName}
          </Link>
          {vehicle.plate ? ` · ${vehicle.plate}` : ""}
        </p>
      </header>
      {locked && <div className="mb-4"><Notice tone="info">{t("locked", { date: formatDate(visit.lockedAt) })}</Notice></div>}
      {visit.isBackfill && (
        <div className="mb-4 space-y-3">
          <Notice tone="warning">
            {t("backfill")}
            {visit.externalWorkshopName ? ` · ${t("externalWorkshop", { name: visit.externalWorkshopName })}` : ""}
          </Notice>
          {!locked && (
            <ActionForm action={closeBackfillAction} submitLabel={t("closeBackfill")}>
              <input type="hidden" name="id" value={visit.id} />
            </ActionForm>
          )}
        </div>
      )}

      <Tabs
        current={tab}
        items={TABS.map((k) => ({
          key: k,
          label: t(`tabs.${TAB_KEYS[k]}`),
          href: `/wizyty/${visit.id}?tab=${k}`,
          count: k === "pozycje" ? items.length : k === "media" ? media.length : k === "aktualnosci" ? updates.length : undefined,
        }))}
      />

      {tab === "przeglad" && (
        <div className="space-y-6">
          {(targets.length > 0 || next.length > 0) && (
            <Card>
              <Eyebrow className="mb-3">{t("statusTitle")}</Eyebrow>
              {openInitial && (
                <div className="mb-4">
                  <Notice tone="info">{tq("statusWaiting", { date: formatDateTime(openInitial.sentAt), until: openInitial.validUntil.split("-").reverse().join(".") })}</Notice>
                </div>
              )}
              {/* "Prace zakończone" = finished and checked, not handed over yet (owner's question, 02.11). */}
              {visit.status === "ready" && <p className="mb-4 text-[15px] text-muted">{t("readyMeaning")}</p>}
              <StatusChanger visitId={visit.id} targets={targets} next={next} />
            </Card>
          )}

          {/* R3, right under the status while diagnosing: record the video before moving on to the repair. */}
          {diagnosisOpen && (
            <Card className={hasDiagnosisVideo || visit.diagnosisNoVideoReason ? "" : "border-warning/60"}>
              <Eyebrow className="mb-3">{t("diagnosisTitle")}</Eyebrow>
              {hasDiagnosisVideo ? (
                <p className="text-success">{t("diagnosisVideoOk")}</p>
              ) : (
                <div className="space-y-4">
                  <p className="text-[15px] text-muted">{t("diagnosisLead")}</p>
                  <DiagnosisVideo vehicleId={vehicle.id} visitId={visit.id} maxVideoMinutes={mediaSettings.maxVideoMinutes} />
                  {visit.diagnosisNoVideoReason && <p>{t("diagnosisReasonSaved", { reason: visit.diagnosisNoVideoReason })}</p>}
                  <details className="group">
                    <summary className="cursor-pointer list-none text-[15px] font-semibold text-muted underline underline-offset-4 hover:text-ink">{t("diagnosisNoVideoToggle")}</summary>
                    <div className="mt-3">
                      <ActionForm action={noVideoReasonAction} submitLabel={t("saveReason")}>
                        <input type="hidden" name="id" value={visit.id} />
                        <TextArea id="reason" name="reason" label={t("diagnosisNoVideo")} rows={2} defaultValue={visit.diagnosisNoVideoReason ?? ""} />
                      </ActionForm>
                    </div>
                  </details>
                </div>
              )}
            </Card>
          )}

          {!visit.isBackfill && (
            <Card className={intakeDone ? "" : "border-warning/60"}>
              <Eyebrow className="mb-3">{t("intakeTitle")}</Eyebrow>
              {intakeDone && <p className="mb-1 text-success">✓ {t("intakeDone", { items: checklists.intake.join(", ") })}</p>}
              {(!locked || !intakeDone) && <Collapsible open={!intakeDone} label={t("change")}>
                <ActionForm action={intakeAction} submitLabel={t("saveIntake")}>
                  <input type="hidden" name="id" value={visit.id} />
                  {checklists.intake.map((item) => (
                    <Checkbox key={item} id={`intake-${item}`} name="intake" value={item} label={item} defaultChecked={visit.intakeChecklist?.checked.includes(item)} disabled={locked} />
                  ))}
                </ActionForm>
              </Collapsible>}
            </Card>
          )}

          {!visit.isBackfill && (
            <Card className={visit.scopeApproval ? "" : "border-warning/60"}>
              <Eyebrow className="mb-3">{t("scopeTitle")}</Eyebrow>
              {visit.scopeApproval ? (
                <p className="mb-1">
                  <span className="text-success">✓ </span>
                  {visit.scopeApproval.method === "app" && !visit.scopeApproval.employeeId
                    ? tq("scopeFromApp", { date: formatDateTime(new Date(visit.scopeApproval.at)) })
                    : t("scopeGiven", {
                        method: tl(`approvalMethods.${visit.scopeApproval.method}`),
                        date: formatDateTime(new Date(visit.scopeApproval.at)),
                        name: nameOf(visit.scopeApproval.employeeId),
                      })}
                  {visit.scopeApproval.note ? <span className="block text-muted">{visit.scopeApproval.note}</span> : null}
                </p>
              ) : (
                <p className="mb-3 text-warning">{t("scopeNone")}</p>
              )}
              {editable && (
                <Collapsible open={!visit.scopeApproval} label={t("change")}>
                  <ActionForm action={scopeAction} submitLabel={t("saveScope")}>
                    <input type="hidden" name="id" value={visit.id} />
                    <div className="grid gap-3 sm:grid-cols-2">
                      <Select id="method" name="method" label={t("approvalMethod")} defaultValue={visit.scopeApproval?.method ?? "phone"}>
                        {(["in_person", "phone", "sms", "app"] as const).map((m) => (
                          <option key={m} value={m}>{tl(`approvalMethods.${m}`)}</option>
                        ))}
                      </Select>
                      <Field id="at" name="at" type="datetime-local" label={t("approvalAt")} />
                    </div>
                    <TextArea id="note" name="note" label={t("approvalNote")} rows={2} defaultValue={visit.scopeApproval?.note ?? ""} />
                    {reason}
                  </ActionForm>
                </Collapsible>
              )}
            </Card>
          )}

          {diagnosisDone && (
            <Card>
              <Eyebrow className="mb-3">{t("diagnosisTitle")}</Eyebrow>
              {hasDiagnosisVideo ? (
                <p className="text-success">{t("diagnosisVideoOk")}</p>
              ) : (
                <p>{t("diagnosisReasonSaved", { reason: visit.diagnosisNoVideoReason ?? "" })}</p>
              )}
            </Card>
          )}

          <Card>
            <ActionForm action={detailsAction} submitLabel={t("saveDetails")}>
              <input type="hidden" name="id" value={visit.id} />
              <dl className="grid gap-3 sm:grid-cols-2">
                <div><dt className="label text-muted">{t("mileageIn")}</dt><dd>{visit.mileageInKm != null ? formatKm(visit.mileageInKm) : "—"}</dd></div>
                {visit.mileageOutKm != null && <div><dt className="label text-muted">{t("mileageOut")}</dt><dd>{formatKm(visit.mileageOutKm)}</dd></div>}
              </dl>
              <Field id="eta" name="eta" type="date" label={t("eta")} defaultValue={visit.eta ?? ""} />
              <TextArea id="customerRequest" name="customerRequest" label={t("customerRequest")} defaultValue={visit.customerRequest ?? ""} rows={2} />
              <fieldset>
                <legend className="label mb-1 text-muted">{t("assigned")}</legend>
                <div className="grid sm:grid-cols-2">
                  {staff.map((s) => (
                    <Checkbox key={s.id} id={`assigned-${s.id}`} name="assigned" value={s.id} label={`${s.firstName} ${s.lastName}`.trim()} defaultChecked={visit.assignedEmployeeIds.includes(s.id)} />
                  ))}
                </div>
              </fieldset>
              {reason}
            </ActionForm>
          </Card>

          <Card>
            <Eyebrow className="mb-3">{tvp("tabs.recommendations")}</Eyebrow>
            {visitRecs.length === 0 ? null : (
              <ul className="mb-3 space-y-1">
                {visitRecs.map((r) => (
                  <li key={r.id}>
                    <span className="font-semibold">{r.title}</span>
                    <span className="text-muted"> · {tl(`severity.${r.severity}`)} · {tl(`recStatus.${r.status}`)}</span>
                  </li>
                ))}
              </ul>
            )}
            <Link href={`/pojazdy/${vehicle.id}/rekomendacja?wizyta=${visit.id}` as Route} className={buttonClass("secondary", true)}>
              {tvp("addRecommendation")}
            </Link>
          </Card>

          <Card>
            <Eyebrow className="mb-3">{t("historyTitle")}</Eyebrow>
            <ol className="space-y-2 text-[15px]">
              {changes.map((c) => (
                <li key={c.id}>
                  <span className="font-semibold"><StatusChip status={c.to} /></span>{" "}
                  <span className="text-muted">
                    {formatDateTime(c.at)} · {nameOf(c.by)}
                    {c.notified ? ` · ${t("notified")}` : ""}
                  </span>
                  {c.comment && <span className="block text-muted">{c.comment}</span>}
                </li>
              ))}
            </ol>
          </Card>
        </div>
      )}

      {tab === "pozycje" && (
        <div className="space-y-5">
          {openInitial && <Notice tone="info">{tq("lockedNote")}</Notice>}
          {editable && !openInitial && (
            <>
              {quick.length > 0 && (
                <div>
                  <p className="label mb-2 text-muted">{t("quickAdd")}</p>
                  <div className="flex flex-wrap gap-2">
                    {quick.map((a) => (
                      <Link key={a.id} href={`/wizyty/${visit.id}/pozycje/nowa?akcja=${a.id}` as Route} className="inline-flex min-h-11 items-center rounded-full border border-line px-3 text-[15px] font-semibold hover:border-muted">
                        + {a.namePl}
                      </Link>
                    ))}
                  </div>
                </div>
              )}
              <Link href={`/wizyty/${visit.id}/pozycje/nowa` as Route} className={buttonClass("primary", true)}>{t("addItem")}</Link>
            </>
          )}
          {items.length === 0 ? (
            <EmptyState>{t("itemsEmpty")}</EmptyState>
          ) : (
            <ul className="space-y-3">
              {items.map((i) => (
                <Card as="li" key={i.id} className={i.approvalStatus === "declined" ? "opacity-60" : i.approvalStatus === "pending" ? "border-warning/60" : ""}>
                  <p className="label mb-1 flex justify-between gap-2 text-muted">
                    <span>{tl(`kinds.${i.kind}`)}</span>
                    {canSeeCosts && <span className={i.approvalStatus === "declined" ? "line-through" : ""}>{formatMoney(i.grossGrosze)} {tl("gross")}</span>}
                  </p>
                  {i.approvalStatus !== "approved" && (
                    <p className={`mb-1 text-[13px] font-semibold ${i.approvalStatus === "pending" ? "text-warning" : "text-muted"}`}>
                      {tq(i.approvalStatus === "pending" ? "pendingBadge" : "declinedBadge")}
                    </p>
                  )}
                  <p className="font-bold">{i.name}</p>
                  {i.component && <p>{i.component}</p>}
                  {i.description && <p className="text-muted">{i.description}</p>}
                  {i.parts.length > 0 && (
                    <p className="text-[15px] text-muted">{i.parts.map((p) => `${p.qty}× ${p.name}${p.brand ? ` (${p.brand})` : ""}${p.partNo ? ` ${p.partNo}` : ""}`).join(", ")}</p>
                  )}
                  <p className="mt-1 text-[13px] text-muted">
                    {[
                      i.performedBy ? t("performedBy", { name: nameOf(i.performedBy), date: formatDate(i.performedAt) }) : null,
                      i.torqueConfirmed ? t("torque") : null,
                      i.extraApproval
                        ? i.extraApproval.method === "in_scope"
                          ? t("inApprovedScope", { name: nameOf(i.extraApproval.employeeId) })
                          : t("extraApproval", { method: tl(`approvalMethods.${i.extraApproval.method}`) })
                        : null,
                      i.visibleToCustomer ? null : t("hiddenFromCustomer"),
                      i.nextDueDate || i.nextDueKm ? `→ ${[i.nextDueDate?.split("-").reverse().join("."), i.nextDueKm != null ? formatKm(i.nextDueKm) : null].filter(Boolean).join(" / ")}` : null,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </p>
                  {editable && !openInitial && !lockedItemIds.has(i.id) && (
                    <div className="mt-3 flex flex-wrap gap-2">
                      <Link href={`/wizyty/${visit.id}/pozycje/${i.id}` as Route} className={buttonClass("secondary")}>{t("edit")}</Link>
                      <Link href={`/wizyty/${visit.id}/pozycje/nowa?z=${i.id}` as Route} className={buttonClass("secondary")}>{t("duplicate")}</Link>
                      <ActionForm action={deleteItemAction} submitLabel={t("delete")} variant="ghost" block={false} confirm={t("deleteConfirm")} className="flex flex-wrap items-end gap-2">
                        <input type="hidden" name="itemId" value={i.id} />
                        {locked && <Field id={`reason-${i.id}`} name="editReason" label={t("editReason")} />}
                      </ActionForm>
                    </div>
                  )}
                </Card>
              ))}
            </ul>
          )}
          {totals ? (
            <Card>
              <p className="flex justify-between"><span>{t("totals")} {tl("net")}</span><span>{formatMoney(totals.net)}</span></p>
              <p className="flex justify-between text-muted"><span>{tl("vat")}</span><span>{formatMoney(totals.vat)}</span></p>
              <p className="display mt-2 flex justify-between text-2xl"><span>{tl("gross")}</span><span>{formatMoney(totals.gross)}</span></p>
            </Card>
          ) : (
            items.length > 0 && <p className="text-muted">{t("costsHidden")}</p>
          )}
          {!visit.isBackfill && (
            <QuotePanel
              visitId={visit.id}
              canSendInitial={canSendInitial}
              canSendAdditional={canSendAdditional}
              canEdit={hasCapability(actor.user, "costs.edit")}
              canSeeCosts={quoteData.canSeeCosts}
              next={quoteData.next}
              quotes={quoteData.quotes}
              names={quoteData.names}
              media={media}
            />
          )}
        </div>
      )}

      {tab === "media" && (
        <div className="space-y-6">
          {!locked && (
            <Card>
              <MediaUploader vehicleId={vehicle.id} visitId={visit.id} defaultStage={STAGE_FOR_STATUS[visit.status] ?? "in_progress"} maxVideoMinutes={mediaSettings.maxVideoMinutes} />
            </Card>
          )}
          {media.length === 0 ? (
            <EmptyState>{t("mediaEmpty")}</EmptyState>
          ) : (
            <>
              <Gallery items={media.filter((m) => m.status === "ready")} />
              <ul className="space-y-3">
                {media.map((m) => (
                  <Card as="li" key={m.id}>
                    <div className="flex gap-3">
                      {m.thumbUrl ? <img src={m.thumbUrl} alt={m.caption ?? ""} className="h-20 w-24 shrink-0 rounded-media object-cover" /> : <div className="h-20 w-24 shrink-0 rounded-media bg-bg3" />}
                      <div className="min-w-0 text-[15px]">
                        <p className="font-semibold">{m.type === "video" ? tm("video") : tm("photo")} · {stageLabel(m.stage) ?? "—"}</p>
                        <p className="text-muted">{nameOf(m.uploadedBy)} · {formatDateTime(m.createdAt)}</p>
                        {m.status === "processing" || m.status === "uploading" ? <p className="text-info">{t("processing")}</p> : null}
                        {m.status === "failed" && <p className="text-danger">{t("failed")}</p>}
                        {m.mp4Url && !m.hlsUrl && m.type === "video" && m.status === "ready" && <p className="text-[13px] text-muted">{t("unprocessed")}</p>}
                      </div>
                    </div>
                    {/* A closed visit's media are its record: changes need records.edit_closed and a reason (spec §4). */}
                    {editable && (
                      <details className="mt-2">
                        <summary className="cursor-pointer text-[15px] font-semibold">{tc("edit")}</summary>
                        <div className="mt-3 space-y-3">
                          <ActionForm action={mediaFlagsAction} submitLabel={tc("save")}>
                            <input type="hidden" name="assetId" value={m.id} />
                            <Field id={`caption-${m.id}`} name="caption" label={tm("caption")} defaultValue={m.caption ?? ""} />
                            <Select id={`stage-${m.id}`} name="stage" label={tm("stage")} defaultValue={m.stage ?? ""}>
                              <option value="">—</option>
                              {(["intake", "diagnosis", "in_progress", "replaced_parts", "done"] as const).map((s) => (
                                <option key={s} value={s}>{tl(`stages.${s}`)}</option>
                              ))}
                            </Select>
                            <Toggle id={`vis-${m.id}`} name="visibleToCustomer" label={t("visible")} defaultChecked={m.visibleToCustomer} />
                            <Toggle id={`blur-${m.id}`} name="platesBlurred" label={t("platesBlurred")} defaultChecked={m.platesBlurred} />
                            <Toggle id={`mkt-${m.id}`} name="marketingOk" label={t("marketing")} defaultChecked={m.marketingOk} />
                            {locked && <Field id={`media-reason-${m.id}`} name="editReason" label={t("editReason")} />}
                          </ActionForm>
                          <ActionForm action={deleteMediaAction} submitLabel={t("deleteMedia")} variant="danger" confirm={t("deleteConfirm")}>
                            <input type="hidden" name="assetId" value={m.id} />
                            <input type="hidden" name="visitId" value={visit.id} />
                            {locked && <Field id={`media-delete-reason-${m.id}`} name="editReason" label={t("editReason")} />}
                          </ActionForm>
                        </div>
                      </details>
                    )}
                  </Card>
                ))}
              </ul>
            </>
          )}
        </div>
      )}

      {tab === "aktualnosci" && (
        <div className="space-y-6">
          {!locked && (
            <Card>
              <UpdateComposer visitId={visit.id} vehicleId={vehicle.id} maxVideoMinutes={mediaSettings.maxVideoMinutes} />
            </Card>
          )}
          {updates.length === 0 ? (
            <EmptyState>{t("updatesEmpty")}</EmptyState>
          ) : (
            <ol className="space-y-4">
              {updates.map((u) => (
                <Card as="li" key={u.id}>
                  <p className="label mb-2 text-muted">
                    {t("updateMeta", { name: u.author.firstName, time: `${formatDate(u.publishedAt)} ${formatTime(u.publishedAt)}` })}
                    {u.media.length ? ` · ${t("mediaCount", { count: u.media.length })}` : ""}
                    {stageLabel(u.stage) ? ` · ${stageLabel(u.stage)}` : ""}
                    {!u.visibleToCustomer ? ` · ${t("internal")}` : ""}
                    {u.notify !== "none" ? ` · ${u.notifiedAt ? tl(`notify.${u.notify}`) : t("updateNotNotified")}` : ""}
                  </p>
                  {u.text && <p className="mb-3 whitespace-pre-line">{u.text}</p>}
                  <Gallery items={u.media} />
                </Card>
              ))}
            </ol>
          )}
        </div>
      )}

      {tab === "kontrola" && (
        <div className="space-y-6">
          <Card id="kontrola-jakosci">
            <Eyebrow className="mb-2">{t("qcTitle")}</Eyebrow>
            <p className="mb-3 text-[15px] text-muted">{t("qcLead")}</p>
            {visit.qualityCheck && (
              <p className={`mb-3 ${visit.qualityCheck.passed ? "text-success" : "text-warning"}`}>
                {visit.qualityCheck.passed
                  ? t("qcPassed", { name: nameOf(visit.qualityCheck.checkedBy), date: formatDateTime(new Date(visit.qualityCheck.at)) })
                  : t("qcFailedNote", { name: nameOf(visit.qualityCheck.checkedBy), date: formatDateTime(new Date(visit.qualityCheck.at)) })}
                {visit.qualityCheck.overrideReason ? <span className="block text-muted">{t("overridden", { reason: visit.qualityCheck.overrideReason })}</span> : null}
              </p>
            )}
            {visit.status !== "quality_check" ? (
              <p className="text-muted">{t("qcNotYet")}</p>
            ) : !hasCapability(actor.user, "quality.check") ? (
              <Notice tone="warning">{t("qcNotQualified")}</Notice>
            ) : (
              <ActionForm action={qualityCheckAction} submitLabel={t("qcSubmit")} variant="primary">
                <input type="hidden" name="id" value={visit.id} />
                {checklists.quality.map((q) => (
                  <Checkbox key={q} id={`qc-${q}`} name="qc" value={q} label={q} />
                ))}
                <Field id="qc-comment" name="comment" label={t("comment")} />
              </ActionForm>
            )}
            {visit.status === "quality_check" && actor.user.role === "admin" && (
              <details className="mt-4">
                <summary className="cursor-pointer font-semibold">{t("overrideTitle")}</summary>
                <div className="mt-3">
                  <ActionForm action={overrideAction} submitLabel={t("override")} variant="danger">
                    <input type="hidden" name="id" value={visit.id} />
                    <Field id="override-reason" name="reason" label={t("overrideReason")} />
                  </ActionForm>
                </div>
              </details>
            )}
          </Card>

          <Card id="wydanie">
            <Eyebrow className="mb-3">{t("handoverTitle")}</Eyebrow>
            {visit.status === "delivered" ? (
              <div className="space-y-1">
                <p>{t("handedOver", { date: formatDateTime(visit.deliveredAt) })}</p>
                {visit.partsShown && <p className="text-muted">{t("partsShown")}</p>}
                {visit.partsNotShownReason && <p className="text-muted">{visit.partsNotShownReason}</p>}
                {visit.summaryForCustomer && <p className="whitespace-pre-line">{visit.summaryForCustomer}</p>}
              </div>
            ) : visit.status !== "ready" ? (
              <p className="text-muted">{t("handoverNotYet")}</p>
            ) : (
              <ActionForm action={handoverAction} submitLabel={t("handover")} variant="primary">
                <input type="hidden" name="id" value={visit.id} />
                <div className="grid grid-cols-[1fr_auto] gap-2">
                  <Field id="mileageOut" name="mileageOut" inputMode="numeric" label={t("mileageOut")} defaultValue={visit.mileageInKm != null ? String(visit.mileageInKm) : ""} />
                  <Select id="unit" name="unit" label={tvf("unit")} defaultValue="km">
                    <option value="km">{tl("km")}</option>
                    <option value="mi">{tl("mi")}</option>
                  </Select>
                </div>
                <Toggle id="partsShown" name="partsShown" label={t("partsShown")} />
                <Field id="partsNotShownReason" name="partsNotShownReason" label={t("partsNotShownReason")} />
                <TextArea id="summary" name="summary" label={t("summary")} rows={3} />
                {totals && (
                  <p className="display text-xl">
                    {tl("gross")}: {formatMoney(totals.gross)}
                  </p>
                )}
              </ActionForm>
            )}
          </Card>
          <p className="text-[13px] text-muted">{t("checkedInAt", { date: formatDateTime(visit.checkedInAt) })}</p>
        </div>
      )}
    </Page>
  );
}
