import { and, desc, eq, inArray } from "drizzle-orm";
import { vehicleLabel } from "@/lib/vehicle";
import { recordAudit } from "../audit/log";
import { LIMITS, releaseHits, takeHit } from "../auth/rate-limit";
import { db } from "../db/client";
import { customerProfiles, mileageReadings, outboundMessages, shortLinks, vehicles } from "../db/schema";
import { DomainError } from "../errors";
import { MILEAGE_REQUEST_TEMPLATE } from "../notify/prefs";
import { findShortLink } from "../notify/short-links";
import { recordCustomerMileage } from "./service";

/**
 * The link in a mileage question (F8) lets the customer enter mileage without
 * signing in, like the RSVP and opt-out links: for the cars it was sent for,
 * only while the link's customer still owns them, until the link expires, at
 * most 10 writes per link per day, never below the last reading, each write
 * audited as the customer. "Nie pytaj mnie więcej" switches the question off
 * on every channel. Another signed-in customer gets nothing from it.
 */

type ShortLink = typeof shortLinks.$inferSelect;
type Viewer = { id: string; role: string } | null | undefined;

export type MileageLinkCar = {
  id: string;
  label: string;
  /** The unit the form starts with (a US car's odometer reads miles). */
  unit: "km" | "mi";
  last: { value: number; unit: "km" | "mi"; valueKm: number; readAt: Date } | null;
};

/** The cars a mileage link still covers: in its scope, owned by its customer, active. No plate or VIN. */
export async function mileageLinkCars(link: ShortLink): Promise<MileageLinkCar[]> {
  if (link.scope.type !== "mileage" || link.scope.vehicleIds.length === 0) return [];
  const cars = await db
    .select()
    .from(vehicles)
    .where(and(inArray(vehicles.id, link.scope.vehicleIds), eq(vehicles.currentOwnerId, link.customerId), eq(vehicles.status, "active")));
  const order = new Map(link.scope.vehicleIds.map((id, i) => [id, i]));
  return Promise.all(
    cars
      .sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0))
      .map(async (car) => {
        const [last] = await db
          .select({ value: mileageReadings.value, unit: mileageReadings.unit, valueKm: mileageReadings.valueKm, readAt: mileageReadings.readAt })
          .from(mileageReadings)
          .where(eq(mileageReadings.vehicleId, car.id))
          .orderBy(desc(mileageReadings.readAt))
          .limit(1);
        return { id: car.id, label: vehicleLabel(car), unit: car.origin === "usa" ? "mi" : "km", last: last ?? null } satisfies MileageLinkCar;
      }),
  );
}

/** Whether the customer already switched the question off on every channel. */
export async function mileageQuestionsOff(customerId: string): Promise<boolean> {
  const [p] = await db.select({ prefs: customerProfiles.notificationPrefs }).from(customerProfiles).where(eq(customerProfiles.userId, customerId)).limit(1);
  const m = p?.prefs.mileage;
  return !!m && m.push === false && m.email === false && m.sms === false;
}

async function linkFor(token: string, viewer: Viewer) {
  const link = await findShortLink(token);
  if (!link || link.scope.type !== "mileage") throw new DomainError("not_found");
  // Signed in as someone else: the link shows and does nothing (spec §15 scenario 5).
  if (viewer?.role === "customer" && viewer.id !== link.customerId) throw new DomainError("not_found");
  return { ...link, scope: link.scope };
}

/** At most 10 writes per link per day; a write that fails gives its hit back. */
async function limited<T>(linkId: string, run: () => Promise<T>): Promise<T> {
  const hit = await takeHit(LIMITS.mileageLinkDaily(linkId));
  if (!hit) throw new DomainError("rate_limited");
  try {
    return await run();
  } catch (err) {
    await releaseHits([hit]);
    throw err;
  }
}

/** "Zapisz przebieg" on the link's page. */
export async function mileageByShortLink(token: string, input: { vehicleId: string; value: number; unit: "km" | "mi" }, viewer?: Viewer) {
  const link = await linkFor(token, viewer);
  if (!link.scope.vehicleIds.includes(input.vehicleId)) throw new DomainError("not_found");
  return limited(link.id, () =>
    db.transaction(async (tx) => {
      const [car] = await tx
        .select({ id: vehicles.id })
        .from(vehicles)
        .where(and(eq(vehicles.id, input.vehicleId), eq(vehicles.currentOwnerId, link.customerId), eq(vehicles.status, "active")))
        .for("update")
        .limit(1);
      if (!car) throw new DomainError("not_found");
      return recordCustomerMileage(tx, { actorId: link.customerId }, { ...input, customerId: link.customerId, via: "link" });
    }),
  );
}

/** "Nie pytaj mnie więcej": the mileage question off on every channel (Konto → Powiadomienia shows it), queued ones withdrawn. */
export async function stopMileageRequestsByShortLink(token: string, viewer?: Viewer) {
  const link = await linkFor(token, viewer);
  await limited(link.id, () =>
    db.transaction(async (tx) => {
      const [p] = await tx
        .select({ prefs: customerProfiles.notificationPrefs })
        .from(customerProfiles)
        .where(eq(customerProfiles.userId, link.customerId))
        .for("update")
        .limit(1);
      if (!p) throw new DomainError("not_found");
      const off = { push: false, email: false, sms: false };
      await tx.update(customerProfiles).set({ notificationPrefs: { ...p.prefs, mileage: off } }).where(eq(customerProfiles.userId, link.customerId));
      await tx
        .update(outboundMessages)
        .set({ status: "cancelled", error: "opted_out" })
        .where(and(eq(outboundMessages.userId, link.customerId), eq(outboundMessages.templateKey, MILEAGE_REQUEST_TEMPLATE), eq(outboundMessages.status, "queued")));
      await recordAudit(tx, { actorId: link.customerId }, {
        entity: "customer",
        entityId: link.customerId,
        action: "mileage_requests_off",
        before: { mileage: p.prefs.mileage ?? null },
        after: { mileage: off },
        reason: "mileage_link",
      });
    }),
  );
}
