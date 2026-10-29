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
