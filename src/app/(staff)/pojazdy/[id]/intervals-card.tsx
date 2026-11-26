import type { Route } from "next";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { Eyebrow } from "@/components/brand/speed-lines";
import { ChevronRightIcon } from "@/components/ui/icons";
import { Card } from "@/components/ui/layout";
import { requireStaff } from "@/server/auth/next";
import { listVehicleIntervals, type VehicleIntervalRow } from "@/server/vehicles/intervals";
import { dueText, intervalText } from "./interval-text";

/**
 * Dane tab → "Interwały serwisowe" (F7): what each catalogue action's
 * interval is for this car — from the catalogue or set for this car — and
 * when it is due now. Office staff and admins change it (Zmień); the
 * workshop view only reads it.
 */
export async function VehicleIntervalsCard({ vehicleId }: { vehicleId: string }) {
  const actor = await requireStaff();
  const { rows, canEdit } = await listVehicleIntervals(actor, vehicleId);
  if (rows.length === 0) return null;
  const t = await getTranslations("vehicleIntervals");
  const withInterval = rows.filter((r) => r.vehicle || r.effective.intervalKm != null || r.effective.intervalMonths != null);
  const others = rows.filter((r) => !withInterval.includes(r));

  const row = (r: VehicleIntervalRow) => {
    const due = r.current ? dueText(t, r.current) : null;
    const body = (
      <>
        <span className="min-w-0">
          <span className="block font-semibold">{r.action.namePl}</span>
          <span className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[15px] text-muted">
            <span>{intervalText(t, r.effective)}</span>
            <span
              className={`rounded-full border px-2 py-0.5 text-[12px] font-semibold uppercase tracking-wide ${
                r.effective.source === "vehicle" ? "border-red/70 text-ink" : "border-line text-muted"
              }`}
            >
              {r.effective.source === "vehicle" ? t("intervalCar") : t("intervalCatalog")}
            </span>
          </span>
          {due && <span className="block text-[13px] text-muted">{t("intervalCurrent", { due })}</span>}
          {r.vehicle?.note && <span className="block text-[13px] text-muted italic">{r.vehicle.note}</span>}
        </span>
        {canEdit && (
          <span className="flex shrink-0 items-center gap-1 font-semibold">
            {r.vehicle || r.effective.intervalKm != null || r.effective.intervalMonths != null ? t("intervalChange") : t("intervalSet")}
            <ChevronRightIcon />
          </span>
        )}
      </>
    );
    return (
      <li key={r.action.id}>
        {canEdit ? (
          <Link
            href={`/pojazdy/${vehicleId}/interwal?akcja=${r.action.id}` as Route}
            className="flex min-h-touch items-center justify-between gap-3 py-3 hover:text-red2"
          >
            {body}
          </Link>
        ) : (
          <div className="flex min-h-touch items-center justify-between gap-3 py-3">{body}</div>
        )}
      </li>
    );
  };

  return (
    <Card id="interwaly">
      <Eyebrow className="mb-2">{t("intervalsTitle")}</Eyebrow>
      <p className="mb-2 text-[15px] text-muted">{canEdit ? t("intervalsLead") : t("intervalsLeadReadOnly")}</p>
      <ul className="divide-y divide-line">{withInterval.map(row)}</ul>
      {others.length > 0 && (
        <details className="group mt-2 border-t border-line">
          <summary className="flex min-h-touch cursor-pointer list-none items-center gap-1 font-semibold text-muted transition-colors hover:text-ink [&::-webkit-details-marker]:hidden">
            {t("intervalsOthers", { count: others.length })}
            <ChevronRightIcon className="h-4 w-4 transition-transform duration-200 group-open:rotate-90" />
          </summary>
          <ul className="divide-y divide-line">{others.map(row)}</ul>
        </details>
      )}
    </Card>
  );
}
