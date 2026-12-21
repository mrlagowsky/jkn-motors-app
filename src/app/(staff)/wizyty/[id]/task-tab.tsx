import type { Route } from "next";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { Eyebrow } from "@/components/brand/speed-lines";
import { ActionForm } from "@/components/ui/action-form";
import { buttonClass } from "@/components/ui/button-styles";
import { Checkbox, Select, TextArea } from "@/components/ui/field";
import { Card, Collapsible } from "@/components/ui/layout";
import { StatusChip } from "@/components/ui/status";
import { formatDateTime, formatKm } from "@/lib/format";
import type { Actor } from "@/server/authz/actor";
import { hasCapability } from "@/server/authz/capabilities";
import { getSettings } from "@/server/settings/service";
import { activeVisitsByVehicle } from "@/server/vehicles/service";
import { ACTIVE_STATUSES, nextStepFor, pickableTargets, type VisitStatus } from "@/server/visits/rules";
import { getFlow } from "@/server/visits/service";
import { IntakeProtocolSummary } from "@/components/staff/intake-protocol-fields";
import { assignSelfAction, intakeAction, noVideoReasonAction, scopeAction } from "./actions";
import { DiagnosisVideo } from "./diagnosis-video";
import { StatusChanger } from "./status-changer";
import type { VisitData } from "./visit-data";

/**
 * Tab "Zadanie" (workshop view, owner feedback 26.11.2026): the next step with the
 * one form it needs (R7 protection, R3 video, R1 scope), the status change, what
 * to do, who is at the car ("Biorę to auto") and the status history. No customer
 * details, no staff list, no quotes — the office handles those.
 */
export async function TaskTab({ actor, data }: { actor: Actor; data: VisitData }) {
  const t = await getTranslations("visit");
  const tw = await getTranslations("workshopView.visit");
  const tn = await getTranslations("workshopView.next");
  const th = await getTranslations("workshopView.nextHint");
  const tl = await getTranslations("labels");
  const tvp = await getTranslations("vehiclePage");
  const { visit, vehicle, changes, media, items, names } = data;
  const tp = await getTranslations("intakeProtocol");
  const [checklists, mediaSettings, flow] = await Promise.all([getSettings("checklists"), getSettings("media"), getFlow()]);
  const locked = !!visit.lockedAt;
  const open = !locked && !visit.isBackfill && ACTIVE_STATUSES.includes(visit.status as VisitStatus);
  const checked = visit.intakeChecklist?.checked ?? [];
  const isProtected = checklists.intake.every((i) => checked.includes(i));
  const hasVideo = media.some((m) => m.type === "video" && m.stage === "diagnosis" && m.status !== "failed");
  const hasReason = !!visit.diagnosisNoVideoReason?.trim();
  const diagnosed = visit.status === "diagnosing" || changes.some((c) => c.to === "diagnosing");
  const next = nextStepFor(
    {
      status: visit.status as VisitStatus,
      protected: isProtected,
      hasScopeApproval: !!visit.scopeApproval,
      diagnosed,
      hasDiagnosisVideo: hasVideo,
      hasNoVideoReason: hasReason,
      pendingItems: items.filter((i) => i.approvalStatus === "pending").length,
    },
    { canQc: hasCapability(actor.user, "quality.check"), canClose: hasCapability(actor.user, "records.close") },
    flow,
  );
  const targets = open ? pickableTargets(visit.status as VisitStatus, flow).filter((s) => s !== "cancelled") : [];
  const protocol = visit.intakeProtocol;
  const closed = visit.status === "delivered" || visit.status === "cancelled";
  const otherActive = closed ? (await activeVisitsByVehicle([vehicle.id])).get(vehicle.id) : undefined;
  const me = actor.user.id;
  const assigned = visit.assignedEmployeeIds.map((id) => names.get(id)?.firstName).filter((n): n is string => !!n);
  const isMine = visit.assignedEmployeeIds.includes(me);
  const firstNameOf = (id: string | null | undefined) => (id ? (names.get(id)?.firstName ?? "") : "");
  const done = [
    isProtected && !visit.isBackfill ? tw("protectedOk") : null,
    visit.scopeApproval ? tw("scopeOk") : null,
    hasVideo || hasReason ? tw("videoOk") : null,
  ].filter((x): x is string => !!x);

  return (
    <div className="space-y-6">
      {open && (
        <Card className={next.actionable ? "border-warning/60" : ""}>
          <Eyebrow className="mb-2">{tw("nextTitle")}</Eyebrow>
          <h2 className="heading text-xl">{tn(next.step)}</h2>
          <p className="mt-1 mb-4 text-[15px] text-muted">{th(next.step)}</p>

          {next.step === "protect" && (
            <ActionForm action={intakeAction} submitLabel={t("saveIntake")} variant="primary">
              <input type="hidden" name="id" value={visit.id} />
              {checklists.intake.map((item) => (
                <Checkbox key={item} id={`intake-${item}`} name="intake" value={item} label={item} defaultChecked={checked.includes(item)} />
              ))}
            </ActionForm>
          )}

          {next.step === "diagnosisVideo" && (
            <div className="space-y-4">
              <DiagnosisVideo vehicleId={vehicle.id} visitId={visit.id} maxVideoMinutes={mediaSettings.maxVideoMinutes} />
              <Collapsible open={false} label={t("diagnosisNoVideoToggle")}>
                <ActionForm action={noVideoReasonAction} submitLabel={t("saveReason")}>
                  <input type="hidden" name="id" value={visit.id} />
                  <TextArea id="reason" name="reason" label={t("diagnosisNoVideo")} rows={2} defaultValue={visit.diagnosisNoVideoReason ?? ""} />
                </ActionForm>
              </Collapsible>
            </div>
          )}

          {next.step === "awaitScope" && (
            <ActionForm action={scopeAction} submitLabel={t("saveScope")} variant="primary">
              <input type="hidden" name="id" value={visit.id} />
              <Select id="method" name="method" label={t("approvalMethod")} defaultValue="phone">
                {(["in_person", "phone", "sms"] as const).map((m) => (
                  <option key={m} value={m}>{tl(`approvalMethods.${m}`)}</option>
                ))}
              </Select>
              <TextArea id="note" name="note" label={t("approvalNote")} rows={2} />
            </ActionForm>
          )}

          {next.step === "doQc" && (
            <Link href={`/wizyty/${visit.id}?tab=kontrola#kontrola-jakosci` as Route} className={buttonClass("primary", true)}>
              {tw("goQc")}
            </Link>
          )}
          {next.step === "handover" && (
            <Link href={`/wizyty/${visit.id}?tab=kontrola#wydanie` as Route} className={buttonClass("primary", true)}>
              {tw("goHandover")}
            </Link>
          )}

          {done.length > 0 && (
            <ul className="mt-4 space-y-1 border-t border-line pt-3 text-[15px]">
              {done.map((d) => (
                <li key={d}>
                  <span className="text-success">✓ </span>
                  {d}
                </li>
              ))}
            </ul>
          )}
        </Card>
      )}

      {targets.length > 0 && (
        <Card>
          <Eyebrow className="mb-3">{tw("statusTitle")}</Eyebrow>
          <StatusChanger visitId={visit.id} targets={targets} hideCancel />
        </Card>
      )}

      {closed && !otherActive && (
        <Link href={`/pojazdy/${vehicle.id}/nowa-wizyta` as Route} className={buttonClass("primary", true)}>
          {t("checkInAgain")}
        </Link>
      )}

      <Card>
        <dl className="space-y-3">
          <div>
            <dt className="label text-muted">{tw("todo")}</dt>
            <dd className="whitespace-pre-line">{visit.customerRequest?.trim() || <span className="text-muted">{tw("todoNone")}</span>}</dd>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <dt className="label text-muted">{tw("eta")}</dt>
              <dd className="font-semibold">{visit.eta ? visit.eta.split("-").reverse().join(".") : <span className="font-normal text-muted">{tw("etaNone")}</span>}</dd>
            </div>
            <div>
              <dt className="label text-muted">{tw("mileageIn")}</dt>
              <dd className="font-semibold">{visit.mileageInKm != null ? formatKm(visit.mileageInKm) : "—"}</dd>
            </div>
          </div>
        </dl>
      </Card>

      {/* What was agreed at check-in — above all whether the old parts go back into the car (owner 15.12.2026). */}
      {protocol && !visit.isBackfill && (
        <Card id="protokol">
          <Eyebrow className="mb-3">{tp("title")}</Eyebrow>
          <IntakeProtocolSummary value={protocol} />
        </Card>
      )}

      <Card>
        <Eyebrow className="mb-3">{tw("atCarTitle")}</Eyebrow>
        <p className="mb-3">{assigned.length > 0 ? assigned.join(", ") : <span className="text-muted">{tw("nobody")}</span>}</p>
        {open && (
          <ActionForm action={assignSelfAction} submitLabel={isMine ? tw("releaseCar") : tw("takeCar")} variant={isMine ? "secondary" : "primary"}>
            <input type="hidden" name="id" value={visit.id} />
            <input type="hidden" name="on" value={isMine ? "0" : "1"} />
          </ActionForm>
        )}
      </Card>

      <Link href={`/pojazdy/${vehicle.id}/rekomendacja?wizyta=${visit.id}` as Route} className={buttonClass("secondary", true)}>
        {tvp("addRecommendation")}
      </Link>

      {changes.length > 0 && (
        <Card>
          <Collapsible open={false} label={tw("historyTitle")}>
            <ol className="space-y-2 text-[15px]">
              {changes.map((c) => (
                <li key={c.id}>
                  <StatusChip status={c.to} />{" "}
                  <span className="text-muted">
                    {formatDateTime(c.at)}
                    {firstNameOf(c.by) ? ` · ${firstNameOf(c.by)}` : ""}
                  </span>
                  {c.comment && <span className="block text-muted">{c.comment}</span>}
                </li>
              ))}
            </ol>
          </Collapsible>
        </Card>
      )}
    </div>
  );
}
