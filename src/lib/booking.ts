import { addDaysToDay, isPublicHoliday, weekdayOf } from "./calendar";

/**
 * Bay capacity for online booking (phase 3, package US-C03). Time is counted
 * in half-days: a car is dropped off in the morning or the afternoon and
 * holds one bay for a number of half-days that depends on the service
 * category. Days the workshop is closed (not a booking weekday, or a public
 * holiday) are skipped. Pure functions, shared by the server and tests.
 */

export type DayPart = "morning" | "afternoon";
export const DAY_PARTS: readonly DayPart[] = ["morning", "afternoon"];
export type HalfDay = { day: string; part: DayPart };

export type BayType = "mechanical" | "bodywork";

/**
 * What a customer can book (owner, 02.11.2026), several at once. Labels:
 * messages "bookingServices.<key>". How long each holds a bay and whether it
 * needs the bodywork bay are settings, never shown to the customer.
 */
export const BOOKING_SERVICES = ["serwis", "ogledziny", "wulkanizacja", "klimatyzacja", "powypadkowa", "usa", "antykorozja", "tuning"] as const;
export type BookingService = (typeof BOOKING_SERVICES)[number];
export const isBookingService = (v: string): v is BookingService => (BOOKING_SERVICES as readonly string[]).includes(v);

export type ServiceRules = { halfDays: Record<BookingService, number>; bodywork: Record<BookingService, boolean> };
export type Need = { halfDays: number; type: BayType };

/** The longest of the chosen services; the bodywork bay when any of them needs it. Nothing chosen: a service. */
export function requirementsFor(services: readonly string[], rules: ServiceRules): Need {
  const chosen = services.filter(isBookingService);
  if (chosen.length === 0) return { halfDays: rules.halfDays.serwis, type: "mechanical" };
  return {
    halfDays: Math.max(...chosen.map((s) => rules.halfDays[s])),
    type: chosen.some((s) => rules.bodywork[s]) ? "bodywork" : "mechanical",
  };
}

/** Key of one capacity need, e.g. "mechanical:2". */
export const needKey = (n: Need) => `${n.type}:${n.halfDays}`;

export const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

/**
 * The half-day a drop-off falls in. Without a time ("jeszcze nie wiem —
 * w godzinach 8–18") the car may come at opening, so it holds the bay from the morning.
 */
export function partForTime(time: string | null, splitAt: string): DayPart {
  return time && time >= splitAt ? "afternoon" : "morning";
}

/** Full hours a car can be dropped off: from opening until an hour before closing (8:00 … 17:00 for 8–18). */
export function dropOffHours(from: string, to: string): string[] {
  const [fh, fm] = from.split(":").map(Number);
  const [th, tm] = to.split(":").map(Number);
  const out: string[] = [];
  // A full hour fits while it starts before closing (18:30 closing still takes 18:00).
  for (let h = fm > 0 ? fh + 1 : fh; h < th || (h === th && tm > 0); h++) out.push(`${String(h).padStart(2, "0")}:00`);
  return out;
}

/** What the car comes for: the chosen services, then the customer's own words. */
export function describeJob(services: readonly string[], what: string | null | undefined, label: (s: BookingService) => string) {
  return [services.filter(isBookingService).map(label).join(", "), what?.trim()].filter(Boolean).join(" — ");
}

/** A day a customer asked for: with an hour, or none ("w godzinach otwarcia", or an old morning/afternoon). */
type AskedDay = { date: string; time?: string | null };

/** "23.12" or "23.12, 27.12": the days a customer asked for, as messages and Terminy name them. */
export function requestedDays(slots: readonly AskedDay[]) {
  return [...new Set(slots.map((s) => `${s.date.slice(8, 10)}.${s.date.slice(5, 7)}`))].join(", ");
}

/**
 * Whether a date staff confirm is one the customer asked for (owner
 * 22.12.2026): the same day, and the same hour when they named one — a day
 * without an hour takes any. No days at all: nothing to differ from.
 */
export function isRequestedDate(slots: readonly AskedDay[], at: { day: string; time: string }) {
  return slots.length === 0 || slots.some((s) => s.date === at.day && (!s.time || s.time === at.time));
}
export type CapacityBay = { id: string; type: BayType };
/** A booking holds its bay from (day, part) to (endDay, endPart), inclusive. */
export type CapacityBooking = { id?: string; bayId: string | null; day: string; part: DayPart; endDay: string; endPart: DayPart };
/** A closed bay, or with no bay the whole workshop; no part = the whole day. */
export type CapacityClosure = { bayId: string | null; fromDay: string; toDay: string; part: DayPart | null };

/** Sortable key: "2026-11-02:0" for the morning, ":1" for the afternoon. */
export const slotKey = (s: HalfDay) => `${s.day}:${s.part === "morning" ? 0 : 1}`;

export function parseSlotKey(key: string): HalfDay | null {
  const m = /^(\d{4}-\d{2}-\d{2}):([01])$/.exec(key);
  return m ? { day: m[1], part: m[2] === "0" ? "morning" : "afternoon" } : null;
}

/** The workshop takes cars on the configured weekdays (1 = Monday), never on public holidays. */
export function isOpenDay(day: string, weekdays: readonly number[]) {
  return weekdays.includes(weekdayOf(day)) && !isPublicHoliday(day);
}

const nextHalf = (s: HalfDay): HalfDay => (s.part === "morning" ? { day: s.day, part: "afternoon" } : { day: addDaysToDay(s.day, 1), part: "morning" });

/** The open half-days a booking of `halfDays` starting at `start` takes. */
export function span(start: HalfDay, halfDays: number, weekdays: readonly number[]): HalfDay[] {
  if (weekdays.length === 0) return [];
  const out: HalfDay[] = [];
  let cur = start;
  // At most a year of calendar half-days: with at least one open weekday this always ends.
  for (let i = 0; out.length < halfDays && i < 2 * 366; i++, cur = nextHalf(cur)) {
    if (isOpenDay(cur.day, weekdays)) out.push(cur);
  }
  return out;
}

/** Whether a booking holds its bay in this half-day. */
export function holds(b: Pick<CapacityBooking, "day" | "part" | "endDay" | "endPart">, s: HalfDay) {
  const k = slotKey(s);
  return slotKey({ day: b.day, part: b.part }) <= k && k <= slotKey({ day: b.endDay, part: b.endPart });
}

function closes(c: CapacityClosure, bayId: string, s: HalfDay) {
  return (c.bayId === null || c.bayId === bayId) && c.fromDay <= s.day && s.day <= c.toDay && (c.part === null || c.part === s.part);
}

export function bayIsFree(bayId: string, slots: HalfDay[], bookings: CapacityBooking[], closures: CapacityClosure[]) {
  return !slots.some((s) => bookings.some((b) => b.bayId === bayId && holds(b, s)) || closures.some((c) => closes(c, bayId, s)));
}

/** The first bay of the type (in the given order) free for every half-day, or null. */
export function freeBay(bays: CapacityBay[], type: BayType, slots: HalfDay[], bookings: CapacityBooking[], closures: CapacityClosure[]) {
  if (slots.length === 0) return null;
  return bays.find((b) => b.type === type && bayIsFree(b.id, slots, bookings, closures))?.id ?? null;
}

/**
 * For each candidate start: the bay a booking would get, or null when none is
 * free for its whole length.
 */
export function availability(opts: {
  starts: HalfDay[];
  halfDays: number;
  weekdays: readonly number[];
  type: BayType;
  bays: CapacityBay[];
  bookings: CapacityBooking[];
  closures: CapacityClosure[];
}) {
  const out = new Map<string, string | null>();
  for (const start of opts.starts) {
    out.set(slotKey(start), freeBay(opts.bays, opts.type, span(start, opts.halfDays, opts.weekdays), opts.bookings, opts.closures));
  }
  return out;
}

/** How many of a day's bay half-days are taken (for the week strip). */
export function dayLoad(day: string, bays: CapacityBay[], bookings: CapacityBooking[], closures: CapacityClosure[]) {
  let taken = 0;
  for (const bay of bays) {
    for (const part of DAY_PARTS) {
      if (!bayIsFree(bay.id, [{ day, part }], bookings, closures)) taken++;
    }
  }
  return { taken, total: bays.length * 2 };
}
