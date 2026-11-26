import { and, eq, gt, inArray, isNotNull, isNull, like, max, ne, or, sql } from "drizzle-orm";
import { checkVin } from "@/lib/vehicle";
import { recordAudit } from "../audit/log";
import { assertAdmin, assertRecentMfa, auditContext, type Actor } from "../authz/actor";
import { cancelVehicleBookings } from "../booking/service";
import { now } from "../clock";
import { db, type Tx } from "../db/client";
import { outboundMessages, recommendations, reminders, shortLinks, users, vehicleOwnerships, vehicles, visits } from "../db/schema";
import { DomainError, validationError } from "../errors";
import { MILEAGE_REQUEST_TEMPLATE } from "../notify/prefs";
import { syncRecommendationReminder } from "../reminders/lifecycle";
import { scheduleReminderRun } from "../reminders/schedule";
import { getSettings } from "../settings/service";
import { ACTIVE_STATUSES } from "../visits/rules";

/**
 * Who owns a car (owner feedback 26.11.2026, F6). History follows the car:
 * visits, items, media, mileage, reminders and recommendations stay with it,
 * and each customer sees only the visits of their own ownership period.
 *
 * - "Odepnij od klienta" (detachVehicle): the car is sold; it has no owner
 *   ("bez właściciela") until an admin attaches it again.
 * - "Przypisz do klienta" (attachVehicle): to a customer; from another owner
 *   it is a transfer. Asks for 2FA again (it gives a person the car's data).
 * - "Przypisz auto po VIN" (transferVehicle): the same, found by its VIN.
 *
 * Admin only, reason optional, audited, no message to anyone. When an owner's
 * period ends, what was theirs on the car ends with it: links to the car,
 * bookings ahead, queued messages about it (a mileage question too), their
 * snoozes, notes, "already done", their nickname and cover photo; what they declined is open again for
 * the next owner.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const OPEN_STATES = ["upcoming", "due_soon", "due", "overdue"] as const;
const PENDING_STATES = [...OPEN_STATES, "booked"] as const;

type Car = typeof vehicles.$inferSelect;
export type OwnershipEndCause = "vehicle_detached" | "vehicle_transferred";
/** vehicle_ownerships.end_reason; the staff history labels these (vehicleOwner.endReasons). */
export const END_REASON: Record<OwnershipEndCause, "detached" | "transfer"> = { vehicle_detached: "detached", vehicle_transferred: "transfer" };

export type OwnershipEnded = { cancelledBookings: number; revokedLinks: number; cancelledMessages: number; reopened: number };
const NOTHING_ENDED: OwnershipEnded = { cancelledBookings: 0, revokedLinks: 0, cancelledMessages: 0, reopened: 0 };

const cleanReason = (r: string | null | undefined) => r?.trim().slice(0, 500) || null;

async function lockCar(tx: Tx, vehicleId: string) {
  if (!UUID.test(vehicleId)) throw new DomainError("not_found");
  const [car] = await tx.select().from(vehicles).where(eq(vehicles.id, vehicleId)).for("update").limit(1);
  if (!car) throw new DomainError("not_found");
  return car;
}

/** A customer who can own a car: not deactivated (nor anonymised). */
async function targetCustomer(tx: Tx, customerId: string) {
  if (!UUID.test(customerId)) throw new DomainError("not_found");
  const [to] = await tx
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.id, customerId), eq(users.role, "customer"), ne(users.status, "deactivated")))
    .limit(1);
  if (!to) throw new DomainError("not_found");
  return to;
}

/** A car in the workshop belongs to the visit's customer until it is handed over or cancelled. */
export async function assertMovable(tx: Tx, vehicleId: string, field = "vehicle") {
  const [inside] = await tx
    .select({ id: visits.id })
    .from(visits)
    .where(and(eq(visits.vehicleId, vehicleId), inArray(visits.status, ACTIVE_STATUSES), eq(visits.isBackfill, false)))
    .limit(1);
  if (inside) throw new DomainError("validation", { issues: [{ field, code: "vin_car_in_workshop" }], activeVisitId: inside.id });
}

/** mileagePath() for a question about several cars (reminders/mileage-requests.ts). */
const MULTI_CAR_MILEAGE_PATH = "/garaz/przebieg";

/**
 * A cancelled mileage question about several cars also named their other cars,
 * claimed (vehicles.mileage_requested_at) when it was queued: those are asked
 * again on a later run. A claim is at most the question's sendAfter and newer
 * than any earlier question's, so claims of questions that did go out stay.
 */
async function releaseMileageClaims(tx: Tx, customerId: string, soldCarId: string) {
  const [{ last }] = await tx
    .select({ last: max(outboundMessages.sendAfter) })
    .from(outboundMessages)
    .where(
      and(
        eq(outboundMessages.userId, customerId),
        eq(outboundMessages.templateKey, MILEAGE_REQUEST_TEMPLATE),
        ne(outboundMessages.status, "cancelled"),
      ),
    );
  await tx
    .update(vehicles)
    .set({ mileageRequestedAt: null })
    .where(
      and(
        eq(vehicles.currentOwnerId, customerId),
        ne(vehicles.id, soldCarId),
        last ? gt(vehicles.mileageRequestedAt, last) : isNotNull(vehicles.mileageRequestedAt),
      ),
    );
}

/**
 * Close the current owner's period and end what was theirs on the car (see
 * the file comment). Does nothing for a car without an owner. The caller
 * holds the car FOR UPDATE and sets the new owner (or none) afterwards.
 */
export async function endOwnershipTx(tx: Tx, car: Car, at: Date, cause: OwnershipEndCause, actorId: string | null): Promise<OwnershipEnded> {
  const from = car.currentOwnerId;
  if (!from) return { ...NOTHING_ENDED };
  await tx
    .update(vehicleOwnerships)
    .set({ to: at, endReason: END_REASON[cause], updatedAt: at })
    .where(and(eq(vehicleOwnerships.vehicleId, car.id), isNull(vehicleOwnerships.to)));

  // Their links to the car or any of its visits stop working (links to their whole garage stay).
  const carVisits = (await tx.select({ id: visits.id }).from(visits).where(eq(visits.vehicleId, car.id))).map((v) => v.id);
  const revoked = await tx
    .update(shortLinks)
    .set({ revokedAt: at })
    .where(
      and(
        eq(shortLinks.customerId, from),
        isNull(shortLinks.revokedAt),
        or(
          sql`${shortLinks.scope}->>'vehicleId' = ${car.id}`,
          carVisits.length ? inArray(sql<string>`${shortLinks.scope}->>'visitId'`, carVisits) : undefined,
          // A mileage question's link names the cars it asks about (F8).
          sql`${shortLinks.scope}->>'type' = 'mileage' and ${shortLinks.scope}->'vehicleIds' @> ${JSON.stringify([car.id])}::jsonb`,
        ),
      ),
    )
    .returning({ id: shortLinks.id });

  // Bookings ahead are cancelled without a message (and release what they had booked).
  const cancelledBookings = await cancelVehicleBookings(tx, car.id, from, cause);
  // Messages about the car still waiting to go out (reminders deferred by the cap or quiet hours),
  // and a mileage question still waiting: about this car, or about several of theirs (see mileagePath).
  const cancelled = await tx
    .update(outboundMessages)
    .set({ status: "cancelled", error: cause, updatedAt: at })
    .where(
      and(
        eq(outboundMessages.userId, from),
        eq(outboundMessages.status, "queued"),
        or(
          eq(outboundMessages.url, `/garaz/${car.id}`),
          and(
            eq(outboundMessages.templateKey, MILEAGE_REQUEST_TEMPLATE),
            or(like(outboundMessages.url, `/garaz/${car.id}?%`), eq(outboundMessages.url, MULTI_CAR_MILEAGE_PATH)),
          ),
        ),
      ),
    )
    .returning({ id: outboundMessages.id, url: outboundMessages.url });
  if (cancelled.some((m) => m.url === MULTI_CAR_MILEAGE_PATH)) await releaseMileageClaims(tx, from, car.id);

  // What they declined, the next owner hasn't: open again.
  const reopenedReminders = await tx
    .update(reminders)
    .set({ state: "upcoming", closedReason: null, updatedAt: at })
    .where(
      and(
        eq(reminders.vehicleId, car.id),
        or(
          and(eq(reminders.state, "dismissed"), like(reminders.closedReason, "declined%")),
          // Booked by phone or by their confirmed request (no booking left to release it).
          and(eq(reminders.state, "booked"), or(eq(reminders.closedReason, "contact:booked"), like(reminders.closedReason, "request:%"))),
        ),
      ),
    )
    .returning({ id: reminders.id });
  const reopenedRecs = await tx
    .update(recommendations)
    .set({ status: "open", declinedReason: null, updatedAt: at })
    .where(
      and(
        eq(recommendations.vehicleId, car.id),
        or(eq(recommendations.status, "declined"), and(eq(recommendations.status, "scheduled"), isNull(recommendations.resolvedByItemId))),
      ),
    )
    .returning();
  // A declined recommendation's reminder was closed by the app: it comes back with it.
  for (const rec of reopenedRecs) await syncRecommendationReminder(tx, rec, actorId);

  // Their own state on the car goes with them (privacy, and it would mislead the next owner).
  await tx
    .update(reminders)
    .set({ snoozedUntil: null, customerReportedDoneAt: null, assignedTo: null, note: null, updatedAt: at })
    .where(and(eq(reminders.vehicleId, car.id), inArray(reminders.state, [...PENDING_STATES])));
  await tx.update(recommendations).set({ snoozedUntil: null, assignedTo: null, updatedAt: at }).where(eq(recommendations.vehicleId, car.id));
  // Their mileage question's claim too: the next owner is asked on their own schedule.
  await tx.update(vehicles).set({ nickname: null, coverPhotoId: null, mileageRequestedAt: null }).where(eq(vehicles.id, car.id));
  await scheduleReminderRun(tx, car.id);

  return {
    cancelledBookings,
    revokedLinks: revoked.length,
    cancelledMessages: cancelled.length,
    reopened: reopenedReminders.length + reopenedRecs.length,
  };
}

/**
 * Open the new owner's period: the car is theirs and active again (an archived
 * "sold" car too), and its reminders start their notices afresh (a new cycle,
 * so the earlier owner's notices don't count), subject to the new owner's consent.
 */
export async function startOwnershipTx(tx: Tx, car: Car, toId: string, at: Date, actorId: string) {
  await tx.insert(vehicleOwnerships).values({ vehicleId: car.id, customerId: toId, from: at, createdBy: actorId });
  await tx
    .update(vehicles)
    .set({ currentOwnerId: toId, status: "active", archivedReason: null, mileageRequestedAt: null })
    .where(eq(vehicles.id, car.id));
  await tx
    .update(reminders)
    .set({ cycle: sql`${reminders.cycle} + 1`, updatedAt: at })
    .where(and(eq(reminders.vehicleId, car.id), inArray(reminders.state, [...PENDING_STATES])));
  await scheduleReminderRun(tx, car.id);
}

/** The shared attach core; `field` names the form field a validation issue belongs to. */
async function attachLockedTx(tx: Tx, actor: Actor, car: Car, toId: string, reason: string | null, field: string) {
  if (car.currentOwnerId === toId) throw validationError([{ field, code: "vin_same_owner" }]);
  await assertMovable(tx, car.id, field);
  const at = now();
  const from = car.currentOwnerId;
  const ended = await endOwnershipTx(tx, car, at, "vehicle_transferred", actor.user.id);
  await startOwnershipTx(tx, car, toId, at, actor.user.id);
  await recordAudit(tx, auditContext(actor), {
    entity: "vehicle",
    entityId: car.id,
    action: from ? "transfer" : "attach",
    before: { ownerId: from },
    after: { ownerId: toId, ...ended },
    reason,
  });
  return { vehicleId: car.id, fromCustomerId: from, ...ended };
}

/**
 * Attach a car to a customer inside an existing transaction (the new-customer
 * flow: "Przypisz to auto temu klientowi"). Admin only, cars without an owner
 * only; the caller asks for 2FA again.
 */
export async function attachVehicleTx(tx: Tx, actor: Actor, vehicleId: string, customerId: string) {
  assertAdmin(actor);
  const car = await lockCar(tx, vehicleId);
  if (car.currentOwnerId) throw new DomainError("invalid_state");
  await targetCustomer(tx, customerId);
  return { car, ...(await attachLockedTx(tx, actor, car, customerId, null, "vehicle")) };
}

/** "Odepnij od klienta (sprzedane)": the car has no owner until it is attached again. */
export async function detachVehicle(actor: Actor, vehicleId: string, input: { reason?: string | null } = {}) {
  assertAdmin(actor);
  const reason = cleanReason(input.reason);
  return db.transaction(async (tx) => {
    const car = await lockCar(tx, vehicleId);
    const from = car.currentOwnerId;
    if (!from) throw new DomainError("invalid_state");
    await assertMovable(tx, car.id);
    const ended = await endOwnershipTx(tx, car, now(), "vehicle_detached", actor.user.id);
    await tx.update(vehicles).set({ currentOwnerId: null }).where(eq(vehicles.id, car.id));
    await recordAudit(tx, auditContext(actor), {
      entity: "vehicle",
      entityId: car.id,
      action: "detach",
      before: { ownerId: from },
      after: { ownerId: null, ...ended },
      reason,
    });
    return { vehicleId: car.id, fromCustomerId: from, ...ended };
  });
}

/** "Przypisz do klienta" / "Zmień właściciela": by the car's id, so a car without a VIN can move too. */
export async function attachVehicle(actor: Actor, vehicleId: string, toCustomerId: string, input: { reason?: string | null } = {}) {
  assertAdmin(actor);
  const { stepUpMinutes } = await getSettings("auth");
  assertRecentMfa(actor, stepUpMinutes);
  const reason = cleanReason(input.reason);
  return db.transaction(async (tx) => {
    const to = await targetCustomer(tx, toCustomerId);
    const car = await lockCar(tx, vehicleId);
    return attachLockedTx(tx, actor, car, to.id, reason, "customerId");
  });
}

/**
 * "Przypisz auto po VIN" on the receiving customer's card: a car sold between
 * customers, entered under the wrong one, or without an owner. Reason optional.
 */
export async function transferVehicle(actor: Actor, toCustomerId: string, input: { vin: string; reason?: string | null }) {
  assertAdmin(actor);
  const { stepUpMinutes } = await getSettings("auth");
  assertRecentMfa(actor, stepUpMinutes);
  const reason = cleanReason(input.reason);
  const check = checkVin(input.vin ?? "");
  if (!check.ok) throw validationError([{ field: "vin", code: `vin_${check.reason}` }]);
  if (!UUID.test(toCustomerId)) throw new DomainError("not_found");

  return db.transaction(async (tx) => {
    const to = await targetCustomer(tx, toCustomerId);
    const [found] = await tx.select({ id: vehicles.id }).from(vehicles).where(eq(vehicles.vin, check.vin)).limit(1);
    if (!found) throw validationError([{ field: "vin", code: "vin_unknown" }]);
    const car = await lockCar(tx, found.id);
    const r = await attachLockedTx(tx, actor, car, to.id, reason, "vin");
    return { vehicleId: r.vehicleId, fromCustomerId: r.fromCustomerId, cancelledBookings: r.cancelledBookings };
  });
}
