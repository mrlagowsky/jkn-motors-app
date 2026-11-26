import { getTranslations } from "next-intl/server";
import { ActionForm } from "@/components/ui/action-form";
import { Field } from "@/components/ui/field";
import { Card, EmptyState } from "@/components/ui/layout";
import { formatKm, formatMoney } from "@/lib/format";
import { recommendationsForVehicle } from "@/server/visits/items";
import { recommendationStatusAction } from "./actions";

/** Tab "Rekomendacje": found, not yet done; schedule, decline (with a reason) or reopen. */
export async function RecommendationsTab({ vehicleId, canCosts }: { vehicleId: string; canCosts: boolean }) {
  const t = await getTranslations("vehiclePage");
  const tl = await getTranslations("labels");
  const tr = await getTranslations("recommendationForm");
  const list = await recommendationsForVehicle(vehicleId);
  if (list.length === 0) return <EmptyState>{t("recsEmpty")}</EmptyState>;
  return (
    <ul className="space-y-3">
      {list.map((r) => (
        <Card as="li" key={r.id} className={r.severity === "urgent" && r.status === "open" ? "border-danger/60" : ""}>
          <p className="label mb-1 flex justify-between gap-2 text-muted">
            <span className={r.severity === "urgent" ? "text-danger" : r.severity === "soon" ? "text-warning" : ""}>{tl(`severity.${r.severity}`)}</span>
            <span>{tl(`recStatus.${r.status}`)}</span>
          </p>
          <p className="font-bold">{r.title}</p>
          {r.reason && <p className="text-muted">{r.reason}</p>}
          <p className="text-[15px] text-muted">
            {[r.dueDate ? t("due", { date: r.dueDate.split("-").reverse().join(".") }) : null, r.dueKm != null ? t("dueKm", { km: formatKm(r.dueKm) }) : null,
              canCosts && (r.costMinGrosze != null || r.costMaxGrosze != null) ? `${formatMoney(r.costMinGrosze ?? 0)} – ${formatMoney(r.costMaxGrosze ?? r.costMinGrosze ?? 0)}` : null]
              .filter(Boolean)
              .join(" · ")}
          </p>
          {r.declinedReason && <p className="text-[15px] text-muted">{r.declinedReason}</p>}
          {(r.status === "open" || r.status === "scheduled") && (
            <div className="mt-3 grid gap-3 sm:grid-cols-2">
              {r.status === "open" && (
                <ActionForm action={recommendationStatusAction} submitLabel={tr("scheduled")}>
                  <input type="hidden" name="id" value={r.id} />
                  <input type="hidden" name="status" value="scheduled" />
                </ActionForm>
              )}
              <ActionForm action={recommendationStatusAction} submitLabel={tr("decline")} variant="ghost">
                <input type="hidden" name="id" value={r.id} />
                <input type="hidden" name="status" value="declined" />
                <Field id={`reason-${r.id}`} name="reason" label={tr("declineReason")} />
              </ActionForm>
            </div>
          )}
          {r.status === "declined" && (
            <div className="mt-3">
              <ActionForm action={recommendationStatusAction} submitLabel={tr("reopen")} variant="ghost">
                <input type="hidden" name="id" value={r.id} />
                <input type="hidden" name="status" value="open" />
              </ActionForm>
            </div>
          )}
        </Card>
      ))}
    </ul>
  );
}
