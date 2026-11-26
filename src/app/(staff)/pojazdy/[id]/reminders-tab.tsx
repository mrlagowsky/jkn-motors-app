import { getTranslations } from "next-intl/server";
import { EmptyState } from "@/components/ui/layout";
import { formatKm } from "@/lib/format";
import { openRemindersForVehicle } from "@/server/reminders/service";

/** Tab "Przypomnienia": the car's open reminders with their due date / mileage and state. */
export async function RemindersTab({ vehicleId }: { vehicleId: string }) {
  const t = await getTranslations("vehiclePage");
  const tl = await getTranslations("labels");
  const list = await openRemindersForVehicle(vehicleId);
  if (list.length === 0) return <EmptyState>{t("remindersEmpty")}</EmptyState>;
  return (
    <ul className="divide-y divide-line border-y border-line">
      {list.map((r) => (
        <li key={r.id} className="flex items-center justify-between gap-3 py-3">
          <span>
            <span className="block font-semibold">{r.title}</span>
            <span className="text-[15px] text-muted">
              {[r.dueDate ? t("due", { date: r.dueDate.split("-").reverse().join(".") }) : null, r.dueKm != null ? t("dueKm", { km: formatKm(r.dueKm) }) : null]
                .filter(Boolean)
                .join(" · ")}
            </span>
          </span>
          <span className="text-[13px] text-muted">{tl(`reminderStates.${r.state}`)}</span>
        </li>
      ))}
    </ul>
  );
}
