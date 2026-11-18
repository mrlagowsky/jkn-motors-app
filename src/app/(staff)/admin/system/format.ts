/** Sizes and ages on Stan systemu (pl-PL, like src/lib/format.ts). */

const UNITS = ["B", "KB", "MB", "GB", "TB"];

/** 1536 → "1,5 KB"; 3 221 225 472 → "3 GB". */
export function formatBytes(bytes: number): string {
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < UNITS.length - 1) {
    value /= 1024;
    unit++;
  }
  const digits = unit > 0 && value < 10 ? 1 : 0;
  const text = new Intl.NumberFormat("pl-PL", { maximumFractionDigits: digits, useGrouping: "always" }).format(value);
  // Intl groups with a (narrow) no-break space; the spec shows a plain space.
  return `${text.replace(/[  ]/g, " ")} ${UNITS[unit]}`;
}

/** Which "… temu" message fits an age, and its number. */
export function agoParts(ms: number): { key: "agoNow" | "agoMinutes" | "agoHours" | "agoDays"; n: number } {
  const minutes = Math.floor(Math.max(0, ms) / 60_000);
  if (minutes < 1) return { key: "agoNow", n: 0 };
  if (minutes < 120) return { key: "agoMinutes", n: minutes };
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return { key: "agoHours", n: hours };
  return { key: "agoDays", n: Math.floor(hours / 24) };
}
