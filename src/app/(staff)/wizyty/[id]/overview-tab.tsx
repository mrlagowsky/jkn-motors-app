import type { Route } from "next";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { Eyebrow } from "@/components/brand/speed-lines";
import { ActionForm } from "@/components/ui/action-form";
import { buttonClass } from "@/components/ui/button-styles";
import { Checkbox, Field, Select, TextArea } from "@/components/ui/field";
import { Card, Collapsible, Notice } from "@/components/ui/layout";
import { StatusChip, staffStatusLabel } from "@/components/ui/status";
import { formatDateTime, formatKm } from "@/lib/format";
import type { Actor } from "@/server/authz/actor";
import { hasCapability } from "@/server/authz/capabilities";
import { getSettings } from "@/server/settings/service";
import { activeVisitsByVehicle } from "@/server/vehicles/service";
import { staffDirectory } from "@/server/visits/queries";
import { pickableTargets, type VisitStatus } from "@/server/visits/rules";
import { getFlow } from "@/server/visits/service";
import { detailsAction, intakeAction, noVideoReasonAction, scopeAction } from "./actions";
import { IntakeProtocolCard } from "./intake-protocol";
import { DiagnosisVideo } from "./diagnosis-video";
import { StatusChanger, type NextStep } from "./status-changer";
import { nameOfFrom, type VisitData, type VisitQuoteData } from "./visit-data";

/** Tab "Przegląd": status and next step, R3 diagnosis, R7 protection, R1 scope, details, recommendations, status history. */
export async function OverviewTab({
  actor,
  data,
  quoteData,
  canSendInitial,
}: {
  actor: Actor;
  data: VisitData;
  quoteData: VisitQuoteData;
  canSendInitial: boolean;
}) {
  const t = await getTranslations("visit");
  const tl = await getTranslations("labels");
  const tq = await getTranslations("quotes");
  const tvp = await getTranslations("vehiclePage");
  const tStatus = await getTranslations("statuses");
  const { visit, vehicle, changes, media, recommendations, names } = data;
  const [checklists, mediaSettings, staff, flow, protocolSettings] = await Promise.all([
    getSettings("checklists"),
    getSettings("media"),
    staffDirectory(),
    getFlow(),
    getSettings("intakeProtocol"),
  ]);
  const nameOf = nameOfFrom(names);
  const locked = !!visit.lockedAt;
  const canEditClosed = hasCapability(actor.user, "records.edit_closed");
  const editable = !locked || canEditClosed;
  const targets = locked || visit.isBackfill ? [] : pickableTargets(visit.status as VisitStatus, flow);
  const openInitial = quoteData.quotes.find((q) => q.status === "sent" && q.type === "initial");
  // Forward steps with their own form: finishing goes through the quality check (R4), handing over through R6.
  const moveTo = (s: string) => t("moveTo", { status: staffStatusLabel(tStatus, s) });
  const closed = visit.status === "delivered" || visit.status === "cancelled";
  const otherActive = closed ? (await activeVisitsByVehicle([vehicle.id])).get(vehicle.id) : undefined;
  const next: NextStep[] = visit.isBackfill
    ? []
    : canSendInitial && !openInitial && quoteData.next.initial.lines.length > 0
      ? [{ label: tq("nextSend"), href: `/wizyty/${visit.id}?tab=pozycje#wycena`, hint: tq("nextSendHint") }]
      : visit.status === "quality_check" && flow.qualityCheck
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
  // Without the diagnosis step (owner 15.12.2026) there is no R3 card to fill in.
  const diagnosisOpen = flow.diagnosis && !visit.isBackfill && !locked && (visit.status === "checked_in" || visit.status === "diagnosing" || r3Missing);
  const diagnosisDone = !diagnosisOpen && diagnosed && (hasDiagnosisVideo || !!visit.diagnosisNoVideoReason);
  const reason = locked && canEditClosed ? <Field id="editReason" name="editReason" label={t("editReason")} /> : null;

  return (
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
        <IntakeProtocolCard
          visitId={visit.id}
          value={visit.intakeProtocol}
          editable={!locked}
          byName={visit.intakeProtocol ? nameOf(visit.intakeProtocol.by) : ""}
          washFromGrosze={protocolSettings.washFromGrosze}
          washFreeAboveGrosze={protocolSettings.washFreeAboveGrosze}
        />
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
  );
}
