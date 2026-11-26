import { addMonthsToDay, nextSeasonStart } from "@/lib/calendar";

/**
 * Next-due calculation for catalogue actions, with per-car overrides (owner
 * feedback 26.11.2026). Pure and client-safe: the item forms, the batch entry
 * and src/server/** all count the same way. The database part lives in
 * src/server/catalog/intervals.ts (which re-exports these).
 */

/** The interval fields of a catalogue action. */
export type IntervalAction = {
  intervalKm: number | null;
  intervalMonths: number | null;
  /** "MM-DD": a seasonal action is due at its next season start, not after an interval. */
  seasonStart: string | null;
};

/** A per-car row of vehicle_service_intervals: replaces the catalogue's km/months for that car. */
export type VehicleInterval = { intervalKm: number | null; intervalMonths: number | null; note: string | null };

export type IntervalSource = "catalog" | "vehicle";

export type NextDue = { nextDueDate: string | null; nextDueKm: number | null };

/**
 * When the work is due again.
 * - date: seasonal → the next season start after the day; otherwise the Warsaw
 *   day + intervalMonths (month end clamps: 31.01 + 1 month = 28/29.02);
 * - km: mileage at check-in + intervalKm, when both are known.
 * `performedDay` is the Warsaw calendar day ("YYYY-MM-DD", use warsawDay()).
 */
export function nextDueFor(at: { performedDay: string; mileageInKm: number | null | undefined }, action: IntervalAction | null | undefined): NextDue {
  if (!action) return { nextDueDate: null, nextDueKm: null };
  const nextDueDate = action.seasonStart
    ? nextSeasonStart(at.performedDay, action.seasonStart)
    : action.intervalMonths
      ? addMonthsToDay(at.performedDay, action.intervalMonths)
      : null;
  const nextDueKm = action.intervalKm && at.mileageInKm != null ? at.mileageInKm + action.intervalKm : null;
  return { nextDueDate, nextDueKm };
}

/**
 * The catalogue actions with this car's effective intervals: a per-car row
 * replaces both values (an empty one means "not by that measure"). Seasonal
 * actions always keep the catalogue (their due date comes from the season).
 */
export function withVehicleIntervals<A extends IntervalAction & { id: string }>(
  actions: readonly A[],
  overrides: ReadonlyMap<string, VehicleInterval>,
): (A & { intervalSource: IntervalSource })[] {
  return actions.map((a) => {
    const o = a.seasonStart ? undefined : overrides.get(a.id);
    return o
      ? { ...a, intervalKm: o.intervalKm, intervalMonths: o.intervalMonths, intervalSource: "vehicle" as const }
      : { ...a, intervalSource: "catalog" as const };
  });
}
