import { and, asc, eq, inArray, isNotNull, isNull, ne, sql } from "drizzle-orm";
import { addDaysToDay, nextAllowedSendTime, sendTimeBefore, warsawDay, warsawTime } from "@/lib/calendar";
import { recordAudit, type AuditContext } from "../audit/log";
import { assertAdmin, assertStaff, auditContext, type Actor } from "../authz/actor";
import { eventDateLabel } from "../campaigns/render";
import { now } from "../clock";
import { db, type DbOrTx, type Tx } from "../db/client";
import { campaignRecipients, customerProfiles, eventRsvps, events, users, vehicles } from "../db/schema";
import { DomainError, validationError, type FieldIssue } from "../errors";
import { notifyCustomer } from "../notify/service";
import { getSettings } from "../settings/service";

/**
 * Events with RSVP (spec §7): capacity (guests included) with a waitlist,
 * "Będę" / "Nie dam rady", plus-ones, the car they'll bring, VIP-only or VIP
 * early access, an RSVP deadline, the guest list with door check-in, and a
 * reminder the day before.
 */

type Event = typeof events.$inferSelect;
const UUID = /^[0-9a-f-]{36}$/i;

async function lockEvent(tx: Tx, id: string) {
  if (!UUID.test(id)) throw new DomainError("not_found");
  const [e] = await tx.select().from(events).where(eq(events.id, id)).for("update").limit(1);
  if (!e) throw new DomainError("not_found");
  return e;
}

async function placesTaken(tx: DbOrTx, eventId: string, exceptCustomer?: string) {
  const [row] = await tx
    .select({ n: sql<number>`coalesce(sum(1 + ${eventRsvps.guests}), 0)::int` })
    .from(eventRsvps)
    .where(and(eq(eventRsvps.eventId, eventId), eq(eventRsvps.status, "yes"), exceptCustomer ? ne(eventRsvps.customerId, exceptCustomer) : undefined));
  return Number(row?.n ?? 0);
}

/** Why a customer can't RSVP right now, or null. */
function rsvpBlocker(e: Event, vip: boolean, at: Date): string | null {
  if (e.cancelledAt) return "cancelled";
  if (e.startsAt <= at) return "past";
  if (e.rsvpDeadline && e.rsvpDeadline < at) return "deadline";
  if (e.vipOnly && !vip) return "vip_only";
  if (e.vipEarlyAccessUntil && e.vipEarlyAccessUntil > at && !vip) return "vip_early";
  return null;
}

export type EventView = {
  event: Event;
  placesLeft: number | null;
  myRsvp: typeof eventRsvps.$inferSelect | null;
  blocker: string | null;
  cars: { id: string; label: string }[];
};

/** The event page for one customer (signed in, or holding the invitation link). */
export async function eventForCustomer(eventId: string, customerId: string): Promise<EventView> {
  if (!UUID.test(eventId)) throw new DomainError("not_found");
  const [e] = await db.select().from(events).where(eq(events.id, eventId)).limit(1);
  if (!e) throw new DomainError("not_found");
  const [profile] = await db.select({ vip: customerProfiles.vip }).from(customerProfiles).where(eq(customerProfiles.userId, customerId)).limit(1);
  const [mine] = await db.select().from(eventRsvps).where(and(eq(eventRsvps.eventId, e.id), eq(eventRsvps.customerId, customerId))).limit(1);
  const taken = await placesTaken(db, e.id);
  const cars = await db
    .select({ id: vehicles.id, make: vehicles.make, model: vehicles.model, nickname: vehicles.nickname })
    .from(vehicles)
    .where(and(eq(vehicles.currentOwnerId, customerId), eq(vehicles.status, "active")));
  return {
    event: e,
    placesLeft: e.capacity == null ? null : Math.max(0, e.capacity - taken),
    myRsvp: mine ?? null,
    blocker: rsvpBlocker(e, profile?.vip ?? false, now()),
    cars: cars.map((c) => ({ id: c.id, label: c.nickname || `${c.make} ${c.model}` })),
  };
}

/**
 * "Będę" / "Nie dam rady". A "yes" beyond capacity goes to the waitlist; a
 * cancelled "yes" frees places for the waitlist, in order (spec §7).
 */
export async function rsvp(
  ctx: AuditContext,
  input: { eventId: string; customerId: string; going: boolean; guests?: number; vehicleId?: string | null },
) {
  const issues: FieldIssue[] = [];
  const guests = Math.max(0, Math.floor(input.guests ?? 0));
  if (!Number.isFinite(guests)) issues.push({ field: "guests", code: "invalid" });
  if (issues.length) throw validationError(issues);
  return db.transaction(async (tx) => {
    const e = await lockEvent(tx, input.eventId);
    const [profile] = await tx.select({ vip: customerProfiles.vip }).from(customerProfiles).where(eq(customerProfiles.userId, input.customerId)).limit(1);
    const blocker = rsvpBlocker(e, profile?.vip ?? false, now());
    if (blocker) throw new DomainError("rsvp_closed", { reason: blocker });
    if (guests > e.plusOnesAllowed) throw validationError([{ field: "guests", code: "too_many_guests" }]);
    let vehicleId: string | null = null;
    if (input.going && input.vehicleId) {
      const [v] = await tx
        .select({ id: vehicles.id })
        .from(vehicles)
        .where(and(eq(vehicles.id, input.vehicleId), eq(vehicles.currentOwnerId, input.customerId)))
        .limit(1);
      if (!v) throw validationError([{ field: "vehicleId", code: "invalid" }]);
      vehicleId = v.id;
    }
    const [before] = await tx.select().from(eventRsvps).where(and(eq(eventRsvps.eventId, e.id), eq(eventRsvps.customerId, input.customerId))).limit(1);
    let status: "yes" | "no" | "waitlist" = "no";
    if (input.going) {
      const taken = await placesTaken(tx, e.id, input.customerId);
      const fits = e.capacity == null || taken + 1 + guests <= e.capacity;
      // Someone already confirmed keeps their place unless they ask for more than is left.
      status = fits ? "yes" : "waitlist";
    }
    const values = { status, guests: input.going ? guests : 0, vehicleId };
    const [row] = before
      ? await tx.update(eventRsvps).set(values).where(eq(eventRsvps.id, before.id)).returning()
      : await tx.insert(eventRsvps).values({ eventId: e.id, customerId: input.customerId, ...values, createdBy: ctx.actorId }).returning();
    await recordAudit(tx, ctx, { entity: "event", entityId: e.id, action: "rsvp", before: before ? { status: before.status, guests: before.guests } : null, after: values });
    if (before?.status === "yes" && status !== "yes") await promoteWaitlist(tx, e);
    return row;
  });
}

/** Fill freed places from the waitlist, first come first served, and tell them. */
async function promoteWaitlist(tx: Tx, e: Event) {
  const waiting = await tx
    .select()
    .from(eventRsvps)
    .where(and(eq(eventRsvps.eventId, e.id), eq(eventRsvps.status, "waitlist")))
    .orderBy(asc(eventRsvps.createdAt));
  let taken = await placesTaken(tx, e.id);
  for (const w of waiting) {
    if (e.capacity != null && taken + 1 + w.guests > e.capacity) continue;
    await tx.update(eventRsvps).set({ status: "yes" }).where(eq(eventRsvps.id, w.id));
    taken += 1 + w.guests;
    await notifyCustomer(tx, {
      customerId: w.customerId,
      templateKey: "event_waitlist_promoted",
      vars: { wydarzenie: e.title, data_wydarzenia: eventDateLabel(e.startsAt) },
      path: `/wydarzenia/${e.id}`,
      scope: { type: "event", eventId: e.id },
      choice: "auto",
    });
  }
}

export type EventInput = {
  title: string;
  description?: string | null;
  startsAt: string;
  endsAt?: string | null;
  place: string;
  capacity?: number | null;
  rsvpDeadline?: string | null;
  vipOnly?: boolean;
  vipEarlyAccessUntil?: string | null;
  plusOnesAllowed?: number;
  photoAssetId?: string | null;
};

/** "YYYY-MM-DDTHH:MM" in Warsaw time → instant. */
export function parseLocalDateTime(v: string | null | undefined): Date | null {
  if (!v) return null;
  const m = v.match(/^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/);
  return m ? warsawTime(m[1], m[2]) : null;
}

/** Edit an event (admin): date and time, place (default Kasztanowa 34), capacity, deadline, VIP rules, plus-ones. */
export async function saveEvent(actor: Actor, id: string, input: EventInput) {
  assertAdmin(actor);
  const issues: FieldIssue[] = [];
  const startsAt = parseLocalDateTime(input.startsAt);
  const endsAt = parseLocalDateTime(input.endsAt);
  const deadline = parseLocalDateTime(input.rsvpDeadline);
  const early = parseLocalDateTime(input.vipEarlyAccessUntil);
  if (!input.title.trim()) issues.push({ field: "title", code: "required" });
  if (!input.place.trim()) issues.push({ field: "place", code: "required" });
  if (!startsAt) issues.push({ field: "startsAt", code: "invalid_date" });
  if (startsAt && endsAt && endsAt <= startsAt) issues.push({ field: "endsAt", code: "invalid_date" });
  if (startsAt && deadline && deadline > startsAt) issues.push({ field: "rsvpDeadline", code: "invalid_date" });
  if (input.capacity != null && (!Number.isInteger(input.capacity) || input.capacity < 1)) issues.push({ field: "capacity", code: "invalid" });
  if (input.plusOnesAllowed != null && (!Number.isInteger(input.plusOnesAllowed) || input.plusOnesAllowed < 0 || input.plusOnesAllowed > 10)) {
    issues.push({ field: "plusOnesAllowed", code: "invalid" });
  }
  if (issues.length) throw validationError(issues);
  await db.transaction(async (tx) => {
    const before = await lockEvent(tx, id);
    const values = {
      title: input.title.trim(),
      description: input.description?.trim() || null,
      startsAt: startsAt!,
      endsAt,
      place: input.place.trim(),
      capacity: input.capacity ?? null,
      rsvpDeadline: deadline,
      vipOnly: !!input.vipOnly,
      vipEarlyAccessUntil: early,
      plusOnesAllowed: input.plusOnesAllowed ?? 0,
      photoAssetId: input.photoAssetId ?? null,
    };
    await tx.update(events).set(values).where(eq(events.id, id));
    await recordAudit(tx, auditContext(actor), { entity: "event", entityId: id, action: "update", before: { capacity: before.capacity }, after: values });
    // More places (or no limit any more): the waitlist moves up first, in order, before new RSVPs take them.
    const grew = before.capacity != null && (values.capacity == null || values.capacity > before.capacity);
    if (grew && !before.cancelledAt && values.startsAt > now()) await promoteWaitlist(tx, { ...before, ...values });
  });
}

/** Guest list for admins (spec §7): status, guests, car, arrival. */
export async function guestList(actor: Actor, eventId: string) {
  assertStaff(actor);
  return db
    .select({
      rsvp: eventRsvps,
      customer: { id: users.id, firstName: users.firstName, lastName: users.lastName, phone: users.phone, email: users.email },
      vehicle: { make: vehicles.make, model: vehicles.model, plate: vehicles.plate },
      vip: customerProfiles.vip,
    })
    .from(eventRsvps)
    .innerJoin(users, eq(users.id, eventRsvps.customerId))
    .innerJoin(customerProfiles, eq(customerProfiles.userId, users.id))
    .leftJoin(vehicles, eq(vehicles.id, eventRsvps.vehicleId))
    .where(eq(eventRsvps.eventId, eventId))
    .orderBy(asc(eventRsvps.status), asc(users.lastName));
}

/** Tick arrivals at the door (staff phone). */
export async function setArrived(actor: Actor, rsvpId: string, arrived: boolean) {
  assertStaff(actor);
  await db.transaction(async (tx) => {
    const [row] = await tx
      .update(eventRsvps)
      .set({ checkedInAt: arrived ? now() : null })
      .where(eq(eventRsvps.id, rsvpId))
      .returning({ id: eventRsvps.id, eventId: eventRsvps.eventId });
    if (!row) throw new DomainError("not_found");
    await recordAudit(tx, auditContext(actor), { entity: "event", entityId: row.eventId, action: arrived ? "arrived" : "not_arrived", after: { rsvpId } });
  });
}

/** Export of the guest list (CSV, ";" for Excel in Polish locale). */
export async function guestListCsv(actor: Actor, eventId: string) {
  assertAdmin(actor);
  const rows = await guestList(actor, eventId);
  const cell = (v: unknown) => {
    let s = v == null ? "" : String(v);
    if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return `"${s.replace(/"/g, '""')}"`;
  };
  const header = ["status", "imię", "nazwisko", "telefon", "email", "goście", "auto", "VIP", "przyjechał"];
  const lines = rows.map((r) =>
    [
      r.rsvp.status,
      r.customer.firstName,
      r.customer.lastName,
      r.customer.phone,
      r.customer.email,
      r.rsvp.guests,
      r.vehicle?.make ? `${r.vehicle.make} ${r.vehicle.model}${r.vehicle.plate ? ` ${r.vehicle.plate}` : ""}` : "",
      r.vip ? "tak" : "",
      r.rsvp.checkedInAt ? r.rsvp.checkedInAt.toISOString() : "",
    ]
      .map(cell)
      .join(";"),
  );
  await recordAudit(db, auditContext(actor), { entity: "event", entityId: eventId, action: "export", after: { rows: rows.length } });
  return `﻿${[header.map(cell).join(";"), ...lines].join("\r\n")}\r\n`;
}

/**
 * Day-before reminder for everyone who said "Będę" (spec §7, scenario 8):
 * sent on the last day before the event that allows sending (Saturday for a
 * Monday event). Idempotent via remindedAt.
 */
export async function sendEventReminders() {
  const quiet = await getSettings("quietHours");
  const today = warsawDay(now());
  const from = warsawTime(addDaysToDay(today, 1), "00:00");
  const to = warsawTime(addDaysToDay(today, 9), "00:00");
  const upcoming = await db
    .select({ rsvp: eventRsvps, event: events })
    .from(eventRsvps)
    .innerJoin(events, eq(events.id, eventRsvps.eventId))
    .where(
      and(
        eq(eventRsvps.status, "yes"),
        isNull(eventRsvps.remindedAt),
        isNull(events.cancelledAt),
        sql`${events.startsAt} >= ${from}`,
        sql`${events.startsAt} < ${to}`,
      ),
    );
  const due = upcoming.filter(({ event: e }) => {
    const send = sendTimeBefore(warsawDay(e.startsAt), "10:00", quiet);
    return send ? warsawDay(send.at) <= today : warsawDay(e.startsAt) === addDaysToDay(today, 1);
  });
  let sent = 0;
  for (const { rsvp: r, event: e } of due) {
    await db.transaction(async (tx) => {
      const [claimed] = await tx
        .update(eventRsvps)
        .set({ remindedAt: now() })
        .where(and(eq(eventRsvps.id, r.id), isNull(eventRsvps.remindedAt)))
        .returning({ id: eventRsvps.id });
      if (!claimed) return;
      const [u] = await tx.select({ firstName: users.firstName }).from(users).where(eq(users.id, r.customerId)).limit(1);
      await notifyCustomer(tx, {
        customerId: r.customerId,
        templateKey: "event_reminder",
        vars: { imię: u?.firstName ?? "", wydarzenie: e.title, data_wydarzenia: eventDateLabel(e.startsAt) },
        path: `/wydarzenia/${e.id}`,
        scope: { type: "event", eventId: e.id },
        choice: "auto",
        sendAfter: nextAllowedSendTime(now(), quiet),
      });
      sent++;
    });
  }
  return sent;
}

/** Events a customer is invited to (a campaign message) or answered, upcoming first. */
export async function eventsForCustomer(customerId: string) {
  const invited = db
    .select({ id: events.id })
    .from(events)
    .innerJoin(campaignRecipients, eq(campaignRecipients.campaignId, events.campaignId))
    .where(and(eq(campaignRecipients.customerId, customerId), isNotNull(campaignRecipients.outboundMessageId)));
  const answered = db.select({ id: eventRsvps.eventId }).from(eventRsvps).where(eq(eventRsvps.customerId, customerId));
  const ids = [...new Set([...(await invited).map((r) => r.id), ...(await answered).map((r) => r.id)])];
  if (ids.length === 0) return [];
  const rows = await db.select().from(events).where(and(inArray(events.id, ids), sql`${events.startsAt} >= ${new Date(now().getTime() - 86_400_000)}`)).orderBy(asc(events.startsAt));
  const mine = await db.select().from(eventRsvps).where(and(eq(eventRsvps.customerId, customerId), inArray(eventRsvps.eventId, ids)));
  return rows.map((e) => ({ event: e, rsvp: mine.find((m) => m.eventId === e.id) ?? null }));
}
