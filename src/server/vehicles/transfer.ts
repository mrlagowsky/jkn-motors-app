import { and, eq, inArray, isNull, ne, or, sql } from "drizzle-orm";
import { checkVin } from "@/lib/vehicle";
import { recordAudit } from "../audit/log";
import { assertAdmin, assertRecentMfa, auditContext, type Actor } from "../authz/actor";
import { cancelVehicleBookings } from "../booking/service";
import { now } from "../clock";
import { db } from "../db/client";
import { shortLinks, users, vehicleOwnerships, vehicles, visits } from "../db/schema";
import { DomainError, validationError } from "../errors";
import { getSettings } from "../settings/service";
import { ACTIVE_STATUSES } from "../visits/rules";

/**
 * "Przejmij auto po VIN" (spec §3, history follows the VIN): an admin moves a
 * car to another customer — sold between customers, or entered under the
 * wrong one at the counter. The service history stays with the car; each
 * customer sees only the visits of their own ownership period. The previous
 * owner's links to the car stop working and their bookings for it still
 * ahead are cancelled. Asks for 2FA again, needs a reason, and is audited.
 */
export async function transferVehicle(actor: Actor, toCustomerId: string, input: { vin: string; reason: string }) {
  assertAdmin(actor);
  const { stepUpMinutes } = await getSettings("auth");
  assertRecentMfa(actor, stepUpMinutes);
  const reason = input.reason.trim();
  const check = checkVin(input.vin ?? "");
  if (!check.ok || !reason) {
    throw validationError([...(check.ok ? [] : [{ field: "vin", code: `vin_${check.reason}` }]), ...(reason ? [] : [{ field: "reason", code: "required" }])]);
  }
  if (!/^[0-9a-f-]{36}$/i.test(toCustomerId)) throw new DomainError("not_found");

  return db.transaction(async (tx) => {
    const [to] = await tx
      .select({ id: users.id })
      .from(users)
      .where(and(eq(users.id, toCustomerId), eq(users.role, "customer"), ne(users.status, "deactivated")))
      .limit(1);
    if (!to) throw new DomainError("not_found");
    const [car] = await tx.select().from(vehicles).where(eq(vehicles.vin, check.vin)).for("update").limit(1);
    if (!car) throw validationError([{ field: "vin", code: "vin_unknown" }]);
    if (car.currentOwnerId === to.id) throw validationError([{ field: "vin", code: "vin_same_owner" }]);
    // A car in the workshop belongs to the visit's customer until it is handed over or cancelled.
    const [inside] = await tx
      .select({ id: visits.id })
      .from(visits)
      .where(and(eq(visits.vehicleId, car.id), inArray(visits.status, ACTIVE_STATUSES), eq(visits.isBackfill, false)))
      .limit(1);
    if (inside) throw new DomainError("validation", { issues: [{ field: "vin", code: "vin_car_in_workshop" }], activeVisitId: inside.id });

    const at = now();
    const from = car.currentOwnerId;
    await tx.update(vehicleOwnerships).set({ to: at }).where(and(eq(vehicleOwnerships.vehicleId, car.id), isNull(vehicleOwnerships.to)));
    await tx.insert(vehicleOwnerships).values({ vehicleId: car.id, customerId: to.id, from: at, createdBy: actor.user.id });
    // The previous owner's name for the car goes with them; an archived ("sold") car is active again.
    await tx.update(vehicles).set({ currentOwnerId: to.id, status: "active", archivedReason: null, nickname: null }).where(eq(vehicles.id, car.id));

    const carVisits = (await tx.select({ id: visits.id }).from(visits).where(eq(visits.vehicleId, car.id))).map((v) => v.id);
    await tx
      .update(shortLinks)
      .set({ revokedAt: at })
      .where(
        and(
          eq(shortLinks.customerId, from),
          isNull(shortLinks.revokedAt),
          or(
            sql`${shortLinks.scope}->>'vehicleId' = ${car.id}`,
            carVisits.length ? inArray(sql<string>`${shortLinks.scope}->>'visitId'`, carVisits) : undefined,
          ),
        ),
      );
    const cancelledBookings = await cancelVehicleBookings(tx, car.id, from, "vehicle_transferred");
    await recordAudit(tx, auditContext(actor), {
      entity: "vehicle",
      entityId: car.id,
      action: "transfer",
      before: { ownerId: from },
      after: { ownerId: to.id, cancelledBookings },
      reason,
    });
    return { vehicleId: car.id, fromCustomerId: from, cancelledBookings };
  });
}
