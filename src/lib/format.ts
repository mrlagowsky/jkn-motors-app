/**
 * pl-PL formats (spec §11, §13): 14.10.2026 · 1 234,56 zł · 60 000 km,
 * always in Europe/Warsaw. Client-safe.
 */
const TZ = "Europe/Warsaw";

const dateFmt = new Intl.DateTimeFormat("pl-PL", { timeZone: TZ, day: "2-digit", month: "2-digit", year: "numeric" });
const dateTimeFmt = new Intl.DateTimeFormat("pl-PL", {
  timeZone: TZ,
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});
const timeFmt = new Intl.DateTimeFormat("pl-PL", { timeZone: TZ, hour: "2-digit", minute: "2-digit" });
// Intl uses a narrow no-break space as the pl-PL group separator; the spec shows a plain space.
const intFmt = new Intl.NumberFormat("pl-PL", { maximumFractionDigits: 0, useGrouping: "always" });
const moneyFmt = new Intl.NumberFormat("pl-PL", {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
  useGrouping: "always",
});

const nbsp = (s: string) => s.replace(/[  ]/g, " ");

export const formatDate = (d: Date | null | undefined) => (d ? dateFmt.format(d) : "");
export const formatDateTime = (d: Date | null | undefined) => (d ? dateTimeFmt.format(d) : "");
export const formatTime = (d: Date | null | undefined) => (d ? timeFmt.format(d) : "");

const weekdayFmt = new Intl.DateTimeFormat("pl-PL", { timeZone: "UTC", weekday: "short" });
const longDayFmt = new Intl.DateTimeFormat("pl-PL", { timeZone: "UTC", weekday: "long", day: "numeric", month: "long" });

/** A calendar day "2026-11-02" → "pon. 02.11". */
export function formatDayShort(day: string): string {
  return `${weekdayFmt.format(new Date(`${day}T12:00:00Z`))} ${day.slice(8, 10)}.${day.slice(5, 7)}`;
}

const monthFmt = new Intl.DateTimeFormat("pl-PL", { timeZone: TZ, month: "long", year: "numeric" });

/** An instant → "Listopad 2026" (in Warsaw). */
export function formatMonthYear(d: Date): string {
  const s = monthFmt.format(d);
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** A clock time "08:00" → "8:00". */
export const formatHour = (h: string) => h.replace(/^0(?=\d:)/, "");

/** A calendar day "2026-11-02" → "poniedziałek, 2 listopada". */
export function formatDayLong(day: string): string {
  return longDayFmt.format(new Date(`${day}T12:00:00Z`));
}

/** Integer grosze → "1 234,56 zł". */
export function formatMoney(grosze: number | null | undefined): string {
  if (grosze == null) return "";
  return `${nbsp(moneyFmt.format(grosze / 100))} zł`;
}

/** A price or a price range: "1 200,00 zł", or "1 200,00–1 800,00 zł" when the top lies above it. */
export function formatPriceRange(grosze: number, maxGrosze: number | null | undefined): string {
  if (maxGrosze == null || maxGrosze <= grosze) return formatMoney(grosze);
  return `${nbsp(moneyFmt.format(grosze / 100))}–${nbsp(moneyFmt.format(maxGrosze / 100))} zł`;
}

/** 12345 → "12 345". */
export function formatInt(n: number): string {
  return nbsp(intFmt.format(n));
}

export function formatKm(km: number | null | undefined): string {
  if (km == null) return "";
  return `${nbsp(intFmt.format(km))} km`;
}
