import { eq } from "drizzle-orm";
import type { DbOrTx } from "@/server/db/client";
import { vehicleServiceIntervals } from "@/server/db/schema";
import type { VehicleInterval } from "@/lib/intervals";

/**
 * The one helper for every next-due calculation (owner feedback 26.11.2026):
 * per-car service intervals over the catalogue. The pure parts live in
 * src/lib/intervals.ts so client components can import them from there.
 */
export {
  nextDueFor,
  withVehicleIntervals,
  type IntervalAction,
  type IntervalSource,
  type NextDue,
  type VehicleInterval,
} from "@/lib/intervals";

/** This car's per-car intervals, keyed by service action id. No access check: callers authorise. */
export async function vehicleIntervals(conn: DbOrTx, vehicleId: string): Promise<Map<string, VehicleInterval>> {
  const rows = await conn
    .select({
      serviceActionId: vehicleServiceIntervals.serviceActionId,
      intervalKm: vehicleServiceIntervals.intervalKm,
      intervalMonths: vehicleServiceIntervals.intervalMonths,
      note: vehicleServiceIntervals.note,
    })
    .from(vehicleServiceIntervals)
    .where(eq(vehicleServiceIntervals.vehicleId, vehicleId));
  return new Map(rows.map((r) => [r.serviceActionId, { intervalKm: r.intervalKm, intervalMonths: r.intervalMonths, note: r.note }]));
}
