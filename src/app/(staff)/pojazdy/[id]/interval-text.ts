import { formatKm } from "@/lib/format";

/** vehicleIntervals translations. */
type T = (key: "intervalKm" | "intervalMonths" | "intervalOr" | "intervalNone" | "dueOr", values?: Record<string, string | number>) => string;

/** "co 15 000 km lub 12 miesięcy", "co 24 miesiące", "bez interwału" (vehicleIntervals.*). */
export function intervalText(t: T, i: { intervalKm: number | null; intervalMonths: number | null }): string {
  const km = i.intervalKm != null ? t("intervalKm", { km: formatKm(i.intervalKm) }) : null;
  const months = i.intervalMonths != null ? t("intervalMonths", { months: i.intervalMonths }) : null;
  if (km && months) return t("intervalOr", { a: km, b: months });
  return km ?? months ?? t("intervalNone");
}

/** "75 000 km lub 12.05.2027", or null without a due. */
export function dueText(t: T, d: { nextDueDate: string | null; nextDueKm: number | null }): string | null {
  const date = d.nextDueDate ? d.nextDueDate.split("-").reverse().join(".") : null;
  const km = d.nextDueKm != null ? formatKm(d.nextDueKm) : null;
  if (date && km) return t("dueOr", { km, date });
  return km ?? date;
}
