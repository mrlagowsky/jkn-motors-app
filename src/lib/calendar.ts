/**
 * Dates in Europe/Warsaw (spec §11: stored in UTC, the workshop lives in
 * Warsaw time): calendar days, Polish public holidays, working days and the
 * quiet-hours window for reminders and campaigns (spec §5, §7).
 */

export const TZ = "Europe/Warsaw";

const partsFmt = new Intl.DateTimeFormat("en-GB", {
  timeZone: TZ,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
  weekday: "short",
});

const WEEKDAYS: Record<string, number> = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 };

export type WarsawParts = { year: number; month: number; day: number; hour: number; minute: number; second: number; weekday: number };

export function warsawParts(d: Date): WarsawParts {
  const p = Object.fromEntries(partsFmt.formatToParts(d).map((x) => [x.type, x.value]));
  return {
    year: Number(p.year),
    month: Number(p.month),
    day: Number(p.day),
    hour: Number(p.hour),
    minute: Number(p.minute),
    second: Number(p.second),
    weekday: WEEKDAYS[p.weekday],
  };
}

/** "YYYY-MM-DD" of an instant, in Warsaw. */
export function warsawDay(d: Date): string {
  const p = warsawParts(d);
  return `${p.year}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`;
}

/** "HH:MM" of an instant, in Warsaw. */
export function warsawClock(d: Date): string {
  const p = warsawParts(d);
  return `${String(p.hour).padStart(2, "0")}:${String(p.minute).padStart(2, "0")}`;
}

/** The instant at a Warsaw wall-clock time (handles summer/winter time). */
export function warsawTime(day: string, hhmm = "00:00"): Date {
  const [y, m, d] = day.split("-").map(Number);
  const [h, min] = hhmm.split(":").map(Number);
  const guess = Date.UTC(y, m - 1, d, h, min);
  // Offset of Warsaw at that moment (CET +1 / CEST +2).
  const p = warsawParts(new Date(guess));
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute);
  const offset = asUtc - guess;
  return new Date(guess - offset);
}

/** Calendar arithmetic on "YYYY-MM-DD" strings. */
export function addDaysToDay(day: string, days: number): string {
  const [y, m, d] = day.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + days));
  return t.toISOString().slice(0, 10);
}

export function daysBetween(from: string, to: string): number {
  const a = Date.parse(`${from}T00:00:00Z`);
  const b = Date.parse(`${to}T00:00:00Z`);
  return Math.round((b - a) / 86_400_000);
}

export function addMonthsToDay(day: string, months: number): string {
  const [y, m, d] = day.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1 + months, 1));
  const last = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 0)).getUTCDate();
  t.setUTCDate(Math.min(d, last));
  return t.toISOString().slice(0, 10);
}

/** Next start of a seasonal window (MM-DD) strictly after `day` — seasonal reminders repeat yearly (spec §5). */
export function nextSeasonStart(day: string, seasonStart: string): string {
  const year = Number(day.slice(0, 4));
  const thisYear = `${year}-${seasonStart}`;
  return thisYear > day ? thisYear : `${year + 1}-${seasonStart}`;
}

/** ISO weekday 1 (Monday) … 7 (Sunday) of a calendar day. */
export function weekdayOf(day: string): number {
  const wd = new Date(`${day}T12:00:00Z`).getUTCDay();
  return wd === 0 ? 7 : wd;
}

/** Easter Sunday (Gregorian, anonymous algorithm). */
function easter(year: number): string {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

const holidayCache = new Map<number, Set<string>>();

/** Polish statutory public holidays (dni wolne od pracy), incl. Wigilia from 2025. */
export function polishHolidays(year: number): Set<string> {
  const cached = holidayCache.get(year);
  if (cached) return cached;
  const e = easter(year);
  const fixed = ["01-01", "01-06", "05-01", "05-03", "08-15", "11-01", "11-11", "12-25", "12-26"];
  if (year >= 2025) fixed.push("12-24");
  const set = new Set([
    ...fixed.map((md) => `${year}-${md}`),
    e,
    addDaysToDay(e, 1), // Poniedziałek Wielkanocny
    addDaysToDay(e, 49), // Zielone Świątki (Sunday)
    addDaysToDay(e, 60), // Boże Ciało
  ]);
  holidayCache.set(year, set);
  return set;
}

export function isPublicHoliday(day: string): boolean {
  return polishHolidays(Number(day.slice(0, 4))).has(day);
}

/** Monday–Friday and not a public holiday. */
export function isWorkingDay(day: string): boolean {
  return weekdayOf(day) <= 5 && !isPublicHoliday(day);
}

/** Working days from one calendar day to another (exclusive of `from`). */
export function workingDaysBetween(from: string, to: string): number {
  let n = 0;
  for (let d = addDaysToDay(from, 1); d <= to; d = addDaysToDay(d, 1)) if (isWorkingDay(d)) n++;
  return n;
}

export type QuietHours = { days: number[]; start: string; end: string; skipPublicHolidays: boolean };

function sendDayAllowed(day: string, q: QuietHours) {
  return q.days.includes(weekdayOf(day)) && !(q.skipPublicHolidays && isPublicHoliday(day));
}

/**
 * The first moment at or after `at` when automatic messages may go out:
 * allowed weekday, inside start–end, not a public holiday (spec §5:
 * "a job at 20:00 queues sends to 9:00 next day").
 */
export function nextAllowedSendTime(at: Date, q: QuietHours): Date {
  let day = warsawDay(at);
  for (let i = 0; i < 30; i++) {
    if (sendDayAllowed(day, q)) {
      const start = warsawTime(day, q.start);
      const end = warsawTime(day, q.end);
      if (at < start) return start;
      if (at < end) return at;
    }
    day = addDaysToDay(day, 1);
    at = warsawTime(day, "00:00");
  }
  return at;
}

/**
 * When a "the day before" message goes out: at `hhmm` (moved into the window)
 * on the closest allowed day before `day`, at most a week back. A Monday
 * appointment is reminded on Saturday rather than at the door.
 */
export function sendTimeBefore(day: string, hhmm: string, q: QuietHours): { at: Date; daysBefore: number } | null {
  for (let back = 1; back <= 7; back++) {
    const d = addDaysToDay(day, -back);
    if (!sendDayAllowed(d, q)) continue;
    const at = nextAllowedSendTime(warsawTime(d, hhmm), q);
    if (warsawDay(at) === d) return { at, daysBefore: back };
  }
  return null;
}

/** The allowed send window [start, end) of the n-th allowed day from `from` (0 = first allowed day at or after it). */
export function allowedWindow(from: Date, n: number, q: QuietHours): { start: Date; end: Date } {
  let first = nextAllowedSendTime(from, q);
  for (let i = 0; i < n; i++) {
    const day = addDaysToDay(warsawDay(first), 1);
    first = nextAllowedSendTime(warsawTime(day, "00:00"), q);
  }
  const day = warsawDay(first);
  return { start: first, end: warsawTime(day, q.end) };
}
