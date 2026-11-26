import type { Route } from "next";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { buttonClass } from "@/components/ui/button-styles";
import { EmptyState } from "@/components/ui/layout";
import { StatusChip } from "@/components/ui/status";
import { formatDate, formatKm, formatMoney } from "@/lib/format";
import type { Actor } from "@/server/authz/actor";
import { vehicleHistoryForStaff } from "@/server/visits/queries";

/** Tab "Historia": every zlecenie and historic entry of the car (all owners), newest first. */
export async function HistoryTab({
  actor,
  vehicleId,
  canCosts,
  canBackfill = true,
}: {
  actor: Actor;
  vehicleId: string;
  canCosts: boolean;
  /** "Dodaj wpis historyczny": office data entry, not for archived or ownerless cars. */
  canBackfill?: boolean;
}) {
  const t = await getTranslations("vehiclePage");
  const tv = await getTranslations("visit");
  const list = await vehicleHistoryForStaff(actor, vehicleId);
  return (
    <div className="space-y-4">
      {list.length === 0 ? (
        <EmptyState>{t("historyEmpty")}</EmptyState>
      ) : (
        <ul className="divide-y divide-line border-y border-line">
          {list.map((v) => (
            <li key={v.id}>
              <Link href={`/wizyty/${v.id}` as Route} className="flex min-h-touch items-center justify-between gap-3 py-3 hover:text-red2">
                <span className="min-w-0">
                  <span className="block font-bold">
                    {[formatDate(v.checkedInAt), v.number ? tv("number", { number: v.number }) : null].filter(Boolean).join(" · ")}
                  </span>
                  <span className="block truncate text-[15px] text-muted">
                    {[v.mileageInKm != null ? formatKm(v.mileageInKm) : null, v.itemNames.slice(0, 3).join(", ") || null].filter(Boolean).join(" · ")}
                  </span>
                  {(v.isBackfill || v.externalWorkshopName) && (
                    <span className="text-[13px] text-warning">{v.externalWorkshopName ? `${t("external")}: ${v.externalWorkshopName}` : t("backfill")}</span>
                  )}
                </span>
                <span className="flex shrink-0 flex-col items-end gap-1">
                  <StatusChip status={v.status} />
                  {canCosts && v.total ? <span className="text-[13px] text-muted">{formatMoney(v.total)}</span> : null}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
      {canBackfill && (
        <Link href={`/pojazdy/${vehicleId}/nowa-wizyta?wpis=historyczny` as Route} className={buttonClass("ghost", true)}>{t("addBackfill")}</Link>
      )}
    </div>
  );
}
