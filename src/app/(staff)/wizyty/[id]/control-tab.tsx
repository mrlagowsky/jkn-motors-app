import { getTranslations } from "next-intl/server";
import { Eyebrow } from "@/components/brand/speed-lines";
import { ActionForm } from "@/components/ui/action-form";
import { Checkbox, Field, Select, TextArea, Toggle } from "@/components/ui/field";
import { Card, Notice } from "@/components/ui/layout";
import { formatDateTime, formatMoney } from "@/lib/format";
import type { Actor } from "@/server/authz/actor";
import { hasCapability } from "@/server/authz/capabilities";
import { getSettings } from "@/server/settings/service";
import { getFlow } from "@/server/visits/service";
import { handoverAction, overrideAction, qualityCheckAction } from "./actions";
import { nameOfFrom, type VisitData } from "./visit-data";

/** Tab "Kontrola": R4 quality check (and the admin override), handover with R6. */
export async function ControlTab({ actor, data }: { actor: Actor; data: VisitData }) {
  const t = await getTranslations("visit");
  const tl = await getTranslations("labels");
  const tvf = await getTranslations("vehicleForm");
  const { visit, totals, names } = data;
  const tp = await getTranslations("intakeProtocol");
  const [checklists, flow] = await Promise.all([getSettings("checklists"), getFlow()]);
  const nameOf = nameOfFrom(names);
  // Without the quality-check step (owner 15.12.2026) the card shows only for a check already recorded
  // or a car that still sits in that status from before the change.
  const showQc = flow.qualityCheck || !!visit.qualityCheck || visit.status === "quality_check";
  const oldParts = visit.intakeProtocol?.oldParts;

  return (
    <div className="space-y-6">
      {showQc && <Card id="kontrola-jakosci">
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
      </Card>}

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
            {oldParts && <Notice tone="info">{tp("oldParts")}: {tp(`oldPartsChoices.${oldParts}`)}</Notice>}
            {/* R6 only when the owner turns it back on (Ustawienia → Listy kontrolne); off by default since 15.12.2026. */}
            {checklists.partsShownRequired && (
              <>
                <Toggle id="partsShown" name="partsShown" label={t("partsShown")} />
                <Field id="partsNotShownReason" name="partsNotShownReason" label={t("partsNotShownReason")} />
              </>
            )}
            <TextArea id="summary" name="summary" label={t("summary")} rows={3} />
            {/* F4: no amount when no price was entered. */}
            {totals && totals.gross > 0 && (
              <p className="display text-xl">
                {tl("gross")}: {formatMoney(totals.gross)}
              </p>
            )}
          </ActionForm>
        )}
      </Card>
      <p className="text-[13px] text-muted">{t("checkedInAt", { date: formatDateTime(visit.checkedInAt) })}</p>
    </div>
  );
}
