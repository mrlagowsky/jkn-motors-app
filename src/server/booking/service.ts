import { and, asc, desc, eq, gte, inArray, lte, ne, sql } from "drizzle-orm";
import {
  availability,
  bayIsFree,
  DAY_PARTS,
  dayLoad,
  freeBay,
  isOpenDay,
  span,
  type BayType,
  type CapacityBay,
  type DayPart,
  type HalfDay,
} from "@/lib/booking";
import { addDaysToDay, warsawDay, warsawTime } from "@/lib/calendar";
import { vehicleLabel } from "@/lib/vehicle";
import { recordAudit } from "../audit/log";
import { assertAdmin, assertStaff, auditContext, type Actor } from "../authz/actor";
import { now } from "../clock";
import { db, type DbOrTx, type Tx } from "../db/client";
import {
  appointments,
  bayClosures,
  bays,
  customerProfiles,
  customerRequests,
  recommendations,
  reminders,
  serviceCategories,
  users,
  vehicles,
  visits,
} from "../db/schema";
import { DomainError, validationError, type FieldIssue } from "../errors";
import { notifyCustomer } from "../notify/service";
import { scheduleReminderRun } from "../reminders/schedule";
import { getSettings } from "../settings/service";
import { appointmentVars, cancelAppointmentReminders, sendAppointmentMessages } from "./messages";

/**
 * Online booking against bay capacity (phase 3, package US-C03, US-S01/S08).
 *
 * Customers pick a free half-day ("rano" / "po południu") for a service
 * category; the booking takes the first free bay of the right type for as many
 * half-days as the category needs. Staff book, move, cancel and mark no-shows
 * from the Terminarz, and may book without a bay. Until the admin sets the
 * booking days and drop-off times ([BRAK]), customers send a request instead.
 */

export const BOOKING_CATEGORIES = ["mechanika", "renowacje", "modyfikacje", "usa"] as const;
export type BookingCategory = (typeof BOOKING_CATEGORIES)[number];
export type Appointment = typeof appointments.$inferSelect;

/** Bookings that hold their bay. */
const HOLDING = ["scheduled", "checked_in"] as const;
const UUID = /^[0-9a-f-]{36}$/i;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

export async function bookingConfig(conn: DbOrTx = db) {
  const s = await getSettings("booking", conn);
  return { ...s, enabled: s.days.length > 0 && !!s.morningAt && !!s.afternoonAt };
}
type Config = Awaited<ReturnType<typeof bookingConfig>>;

export const dropOffTime = (c: Pick<Config, "morningAt" | "afternoonAt">, part: DayPart) => (part === "morning" ? c.morningAt : c.afternoonAt) ?? "08:00";
const startOf = (c: Config, a: HalfDay) => warsawTime(a.day, dropOffTime(c, a.part));
const bayTypeFor = (c: Config, category: BookingCategory): BayType => (c.bodywork[category] ? "bodywork" : "mechanical");
const isCategory = (v: string | null | undefined): v is BookingCategory => BOOKING_CATEGORIES.includes(v as BookingCategory);

/** Where messages about a booking point; a booking made from a request keeps the request's link. */
export const appointmentPath = (a: { id: string; requestId: string | null }) => (a.requestId ? `/terminy?wizyta=${a.requestId}` : `/terminy?rezerwacja=${a.id}`);

/** One after another: inside a transaction the queries share a connection. */
async function capacity(conn: DbOrTx, fromDay: string, toDay: string, excludeId?: string) {
  const bayRows = await conn.select({ id: bays.id, type: bays.type }).from(bays).where(eq(bays.active, true)).orderBy(asc(bays.sortOrder), asc(bays.name));
  const bookings = await conn
    .select({ id: appointments.id, bayId: appointments.bayId, day: appointments.day, part: appointments.part, endDay: appointments.endDay, endPart: appointments.endPart })
    .from(appointments)
    .where(
      and(
        inArray(appointments.status, [...HOLDING]),
        lte(appointments.day, toDay),
        gte(appointments.endDay, fromDay),
        excludeId ? ne(appointments.id, excludeId) : undefined,
      ),
    );
  const closures = await conn
    .select({ bayId: bayClosures.bayId, fromDay: bayClosures.fromDay, toDay: bayClosures.toDay, part: bayClosures.part })
    .from(bayClosures)
    .where(and(lte(bayClosures.fromDay, toDay), gte(bayClosures.toDay, fromDay)));
  return { bays: bayRows as CapacityBay[], bookings, closures };
}

/** The starts a customer may pick: open days, after the notice period, within the horizon. */
function customerStarts(c: Config) {
  const today = warsawDay(now());
  const earliest = now().getTime() + c.minNoticeHours * 3_600_000;
  const out: HalfDay[] = [];
  for (let d = today; d <= addDaysToDay(today, c.horizonDays); d = addDaysToDay(d, 1)) {
    if (!isOpenDay(d, c.days)) continue;
    for (const part of DAY_PARTS) if (startOf(c, { day: d, part }).getTime() >= earliest) out.push({ day: d, part });
  }
  return out;
}

/**
 * The customer's picker: the open days in the horizon and, per category, the
 * starts with a free bay. `excludeId`: the booking being moved does not block itself.
 */
export async function bookingOptions(opts: { excludeId?: string } = {}) {
  const c = await bookingConfig();
  if (!c.enabled) return { enabled: false as const };
  const starts = customerStarts(c);
  const from = warsawDay(now());
  // Long jobs starting near the horizon run past it.
  const cap = await capacity(db, from, addDaysToDay(from, c.horizonDays + 120), opts.excludeId);
  const free = Object.fromEntries(
    BOOKING_CATEGORIES.map((cat) => {
      const map = availability({ starts, halfDays: c.halfDays[cat], weekdays: c.days, type: bayTypeFor(c, cat), ...cap });
      return [cat, [...map].filter(([, bay]) => bay).map(([key]) => key)];
    }),
  ) as Record<BookingCategory, string[]>;
  return {
    enabled: true as const,
    days: [...new Set(starts.map((s) => s.day))],
    times: { morning: c.morningAt!, afternoon: c.afternoonAt! },
    halfDays: c.halfDays,
    free,
  };
}

function validSlot(slot: HalfDay | null | undefined): slot is HalfDay {
  return !!slot && DATE.test(slot.day) && DAY_PARTS.includes(slot.part);
}

/** Customers: an offered start. Staff: any open day from today on. */
function assertSlotAllowed(c: Config, slot: HalfDay, staff: boolean) {
  if (!isOpenDay(slot.day, c.days)) throw new DomainError("slot_unavailable");
  if (staff) {
    if (slot.day < warsawDay(now())) throw validationError([{ field: "day", code: "invalid_date" }]);
    return;
  }
  const t = startOf(c, slot).getTime();
  if (t < now().getTime() + c.minNoticeHours * 3_600_000 || slot.day > addDaysToDay(warsawDay(now()), c.horizonDays)) {
    throw new DomainError("slot_unavailable");
  }
}

/**
 * The bay for a booking. Customers get the first free one of the category's
 * type. Staff choose: "auto" (the same), a bay, or "none" — the car is
 * expected but not on a bay (shown apart in the Terminarz).
 */
async function pickBay(
  tx: Tx,
  opts: { staff: boolean; choice?: string | null; type: BayType; slots: HalfDay[]; excludeId?: string },
) {
  if (opts.staff && opts.choice === "none") return null;
  const cap = await capacity(tx, opts.slots[0].day, opts.slots[opts.slots.length - 1].day, opts.excludeId);
  if (opts.staff && opts.choice && opts.choice !== "auto") {
    if (!UUID.test(opts.choice) || !cap.bays.some((b) => b.id === opts.choice)) throw validationError([{ field: "bay", code: "invalid" }]);
    if (!bayIsFree(opts.choice, opts.slots, cap.bookings, cap.closures)) throw new DomainError("slot_unavailable");
    return opts.choice;
  }
  const bay = freeBay(cap.bays, opts.type, opts.slots, cap.bookings, cap.closures);
  if (!bay) throw new DomainError("slot_unavailable");
  return bay;
}

/** One booking at a time, so two customers can't take the last bay together. */
const lockBooking = (tx: Tx) => tx.execute(sql`select pg_advisory_xact_lock(hashtext('jkn:booking'))`);

export type BookingInput = {
  vehicleId: string;
  categoryId: string;
  what: string;
  note?: string | null;
  slot: HalfDay | null;
  reminderId?: string | null;
  recommendationId?: string | null;
  /** Staff only: "auto", a bay id or "none". */
  bay?: string | null;
};

/** "Umów wizytę" with a free date (US-C03), or a booking made by staff (US-S01). */
export async function bookAppointment(actor: Actor, input: BookingInput) {
  const staff = actor.user.role !== "customer";
  if (staff) assertStaff(actor);
  const c = await bookingConfig();
  if (!c.enabled) throw new DomainError("booking_disabled");
  const issues: FieldIssue[] = [];
  const what = input.what.trim().slice(0, 500);
  if (!what) issues.push({ field: "what", code: "required" });
  if (!isCategory(input.categoryId)) issues.push({ field: "categoryId", code: "required" });
  if (!validSlot(input.slot)) issues.push({ field: "slot", code: "slot_pick" });
  if (issues.length) throw validationError(issues);
  const category = input.categoryId as BookingCategory;
  const slot = input.slot!;
  assertSlotAllowed(c, slot, staff);
  if (!UUID.test(input.vehicleId)) throw new DomainError("not_found");

  return db.transaction(async (tx) => {
    await lockBooking(tx);
    const [vehicle] = await tx.select().from(vehicles).where(eq(vehicles.id, input.vehicleId)).limit(1);
    // A customer books only their own cars; anyone else's is "not found".
    if (!vehicle || vehicle.status === "archived" || (!staff && vehicle.currentOwnerId !== actor.user.id)) throw new DomainError("not_found");
    const slots = span(slot, c.halfDays[category], c.days);
    const bayId = await pickBay(tx, { staff, choice: input.bay, type: bayTypeFor(c, category), slots });

    const reminderIds: string[] = [];
    if (input.reminderId && UUID.test(input.reminderId)) {
      const [r] = await tx.select({ id: reminders.id }).from(reminders).where(and(eq(reminders.id, input.reminderId), eq(reminders.vehicleId, vehicle.id))).limit(1);
      if (r) reminderIds.push(r.id);
    }
    let recommendationId: string | null = null;
    if (input.recommendationId && UUID.test(input.recommendationId)) {
      const [r] = await tx
        .select({ id: recommendations.id })
        .from(recommendations)
        .where(and(eq(recommendations.id, input.recommendationId), eq(recommendations.vehicleId, vehicle.id)))
        .limit(1);
      recommendationId = r?.id ?? null;
    }

    const last = slots[slots.length - 1];
    const [row] = await tx
      .insert(appointments)
      .values({
        customerId: vehicle.currentOwnerId,
        vehicleId: vehicle.id,
        bayId,
        day: slot.day,
        part: slot.part,
        endDay: last.day,
        endPart: last.part,
        halfDays: c.halfDays[category],
        categoryId: category,
        what,
        note: input.note?.trim().slice(0, 1000) || null,
        source: staff ? "staff" : "online",
        reminderIds,
        recommendationId,
        createdBy: actor.user.id,
      })
      .returning();
    await holdLinked(tx, row);
    await sendAppointmentMessages(tx, {
      customerId: row.customerId,
      vehicleId: row.vehicleId,
      day: row.day,
      time: dropOffTime(c, row.part),
      path: appointmentPath(row),
      senderId: staff ? actor.user.id : null,
    });
    await recordAudit(tx, auditContext(actor), {
      entity: "appointment",
      entityId: row.id,
      action: "create",
      after: { vehicleId: row.vehicleId, day: row.day, part: row.part, endDay: row.endDay, endPart: row.endPart, bayId, category, source: row.source },
    });
    return row;
  });
}

/**
 * A request confirmed by staff while booking is on (spec §8 → phase 3): the
 * date also takes a bay, so the Terminarz and the online picker see it.
 */
export async function appointmentFromRequest(
  tx: Tx,
  actor: Actor,
  request: { id: string; customerId: string; vehicleId: string; what: string; note: string | null; reminderIds: string[]; recommendationId: string | null },
  at: { day: string; time: string },
) {
  const c = await bookingConfig(tx);
  if (!c.enabled) return null;
  await lockBooking(tx);
  const part: DayPart = at.time >= (c.afternoonAt ?? "12:00") ? "afternoon" : "morning";
  const halfDays = c.halfDays.mechanika;
  const slots = isOpenDay(at.day, c.days) ? span({ day: at.day, part }, halfDays, c.days) : [{ day: at.day, part }];
  const cap = await capacity(tx, slots[0].day, slots[slots.length - 1].day);
  const last = slots[slots.length - 1];
  const [row] = await tx
    .insert(appointments)
    .values({
      customerId: request.customerId,
      vehicleId: request.vehicleId,
      // No free lift: the car is still expected, without a bay.
      bayId: freeBay(cap.bays, "mechanical", slots, cap.bookings, cap.closures),
      day: at.day,
      part,
      endDay: last.day,
      endPart: last.part,
      halfDays: slots.length,
      categoryId: "mechanika",
      what: request.what || "Wizyta",
      note: request.note,
      source: "request",
      requestId: request.id,
      reminderIds: request.reminderIds,
      recommendationId: request.recommendationId,
      createdBy: actor.user.id,
    })
    .returning();
  await recordAudit(tx, auditContext(actor), { entity: "appointment", entityId: row.id, action: "create", after: { requestId: request.id, day: row.day, part, bayId: row.bayId } });
  return row;
}

/** The reminders a booking covers are "booked"; its recommendation is "scheduled". */
async function holdLinked(tx: Tx, a: Appointment) {
  if (a.reminderIds.length) {
    await tx.update(reminders).set({ state: "booked", closedReason: `appointment:${a.id}` }).where(inArray(reminders.id, a.reminderIds));
  }
  if (a.recommendationId) {
    await tx.update(recommendations).set({ status: "scheduled" }).where(and(eq(recommendations.id, a.recommendationId), eq(recommendations.status, "open")));
  }
  if (a.reminderIds.length) await scheduleReminderRun(tx, a.vehicleId);
}

/** Cancelled or missed: the reminders open again (the engine recomputes them), the recommendation too. */
async function releaseLinked(tx: Tx, a: Appointment) {
  const reasons = [`appointment:${a.id}`, ...(a.requestId ? [`request:${a.requestId}`] : [])];
  const reopened = await tx
    .update(reminders)
    .set({ state: "upcoming", closedReason: null })
    .where(and(eq(reminders.state, "booked"), inArray(reminders.closedReason, reasons)))
    .returning({ id: reminders.id });
  if (a.recommendationId) {
    await tx.update(recommendations).set({ status: "open" }).where(and(eq(recommendations.id, a.recommendationId), eq(recommendations.status, "scheduled")));
  }
  if (reopened.length) await scheduleReminderRun(tx, a.vehicleId);
}

async function lockAppointment(tx: Tx, actor: Actor, id: string) {
  if (!UUID.test(id)) throw new DomainError("not_found");
  const [a] = await tx.select().from(appointments).where(eq(appointments.id, id)).for("update").limit(1);
  // Customers only ever see their own bookings.
  if (!a || (actor.user.role === "customer" && a.customerId !== actor.user.id)) throw new DomainError("not_found");
  if (actor.user.role !== "customer") assertStaff(actor);
  return a;
}

/** Customers change or cancel up to `changeUntilHours` before the drop-off; later, they call. */
export function canCustomerChange(c: Pick<Config, "changeUntilHours" | "morningAt" | "afternoonAt">, a: { day: string; part: DayPart; status: string }) {
  return a.status === "scheduled" && warsawTime(a.day, dropOffTime(c, a.part)).getTime() - now().getTime() >= c.changeUntilHours * 3_600_000;
}

/** Another date (and for staff, another bay). */
export async function rescheduleAppointment(actor: Actor, id: string, input: { slot: HalfDay | null; bay?: string | null }) {
  const staff = actor.user.role !== "customer";
  const c = await bookingConfig();
  if (!c.enabled) throw new DomainError("booking_disabled");
  if (!validSlot(input.slot)) throw validationError([{ field: "slot", code: "slot_pick" }]);
  const slot = input.slot;
  return db.transaction(async (tx) => {
    const a = await lockAppointment(tx, actor, id);
    if (a.status !== "scheduled") throw new DomainError("invalid_state");
    if (!staff && !canCustomerChange(c, a)) throw new DomainError("too_late_to_change");
    assertSlotAllowed(c, slot, staff);
    await lockBooking(tx);
    const category: BookingCategory = isCategory(a.categoryId) ? a.categoryId : "mechanika";
    const slots = span(slot, a.halfDays, c.days);
    const bayId = await pickBay(tx, { staff, choice: input.bay, type: bayTypeFor(c, category), slots, excludeId: a.id });
    const last = slots[slots.length - 1];
    const [row] = await tx
      .update(appointments)
      .set({ day: slot.day, part: slot.part, endDay: last.day, endPart: last.part, bayId })
      .where(eq(appointments.id, a.id))
      .returning();
    await sendAppointmentMessages(tx, {
      customerId: row.customerId,
      vehicleId: row.vehicleId,
      day: row.day,
      time: dropOffTime(c, row.part),
      path: appointmentPath(row),
      senderId: staff ? actor.user.id : null,
    });
    await recordAudit(tx, auditContext(actor), {
      entity: "appointment",
      entityId: a.id,
      action: "reschedule",
      before: { day: a.day, part: a.part, bayId: a.bayId },
      after: { day: row.day, part: row.part, bayId: row.bayId },
    });
    return row;
  });
}

/** Staff move a booking to another bay on the same dates (or off the bays). */
export async function moveToBay(actor: Actor, id: string, bay: string) {
  assertStaff(actor);
  const c = await bookingConfig();
  return db.transaction(async (tx) => {
    const a = await lockAppointment(tx, actor, id);
    if (a.status !== "scheduled" && a.status !== "checked_in") throw new DomainError("invalid_state");
    await lockBooking(tx);
    const slots = c.enabled ? span({ day: a.day, part: a.part }, a.halfDays, c.days) : [{ day: a.day, part: a.part }];
    const bayId = await pickBay(tx, { staff: true, choice: bay, type: "mechanical", slots, excludeId: a.id });
    await tx.update(appointments).set({ bayId }).where(eq(appointments.id, a.id));
    await recordAudit(tx, auditContext(actor), { entity: "appointment", entityId: a.id, action: "move_bay", before: { bayId: a.bayId }, after: { bayId } });
  });
}

/** "Odwołaj". When staff cancel, the customer hears it (with the reason). */
export async function cancelAppointment(actor: Actor, id: string, reason?: string | null) {
  const staff = actor.user.role !== "customer";
  const c = await bookingConfig();
  const why = reason?.trim().slice(0, 500) || null;
  return db.transaction(async (tx) => {
    const a = await lockAppointment(tx, actor, id);
    if (a.status !== "scheduled") throw new DomainError("invalid_state");
    if (!staff && !canCustomerChange(c, a)) throw new DomainError("too_late_to_change");
    await tx
      .update(appointments)
      .set({ status: "cancelled", cancelledAt: now(), cancelledBy: actor.user.id, cancelReason: why })
      .where(eq(appointments.id, a.id));
    await releaseLinked(tx, a);
    await cancelAppointmentReminders(tx, a.customerId, appointmentPath(a));
    if (staff) {
      const [vehicle] = await tx.select().from(vehicles).where(eq(vehicles.id, a.vehicleId)).limit(1);
      const [customer] = await tx.select({ firstName: users.firstName }).from(users).where(eq(users.id, a.customerId)).limit(1);
      await notifyCustomer(tx, {
        customerId: a.customerId,
        templateKey: "appointment_cancelled",
        vars: { imię: customer?.firstName ?? "", data: appointmentVars(startOf(c, a)).data, pojazd: vehicle ? vehicleLabel(vehicle) : "", powód: why },
        path: "/umow",
        scope: { type: "garage" },
        choice: "auto",
        senderId: actor.user.id,
      });
    }
    await recordAudit(tx, auditContext(actor), { entity: "appointment", entityId: a.id, action: "cancel", before: { status: a.status }, after: { status: "cancelled" }, reason: why });
  });
}

/** "Nie przyjechał": the bay frees up and the reminders open again. */
export async function markNoShow(actor: Actor, id: string) {
  assertStaff(actor);
  await db.transaction(async (tx) => {
    const a = await lockAppointment(tx, actor, id);
    if (a.status !== "scheduled" || a.day > warsawDay(now())) throw new DomainError("invalid_state");
    await tx.update(appointments).set({ status: "no_show" }).where(eq(appointments.id, a.id));
    await releaseLinked(tx, a);
    await cancelAppointmentReminders(tx, a.customerId, appointmentPath(a));
    await recordAudit(tx, auditContext(actor), { entity: "appointment", entityId: a.id, action: "no_show", before: { status: a.status }, after: { status: "no_show" } });
  });
}

/** Check-in from a booking ("Przyjmij auto" in the Terminarz). Called inside checkIn's transaction. */
export async function attachVisit(tx: Tx, appointmentId: string, vehicleId: string, visitId: string) {
  if (!UUID.test(appointmentId)) throw new DomainError("not_found");
  const [a] = await tx.select().from(appointments).where(eq(appointments.id, appointmentId)).for("update").limit(1);
  if (!a || a.vehicleId !== vehicleId) throw new DomainError("not_found");
  if (a.status !== "scheduled") throw new DomainError("invalid_state");
  await tx.update(appointments).set({ status: "checked_in", visitId }).where(eq(appointments.id, a.id));
  await cancelAppointmentReminders(tx, a.customerId, appointmentPath(a));
  return a;
}

// ------------------------------------------------------------------ closures

/** Close a bay (or with no bay, the whole workshop) for days or half-days. Admin. */
export async function addClosure(actor: Actor, input: { bayId: string | null; fromDay: string; toDay: string; part: DayPart | null; reason?: string | null }) {
  assertAdmin(actor);
  const issues: FieldIssue[] = [];
  if (!DATE.test(input.fromDay)) issues.push({ field: "fromDay", code: "invalid_date" });
  if (!DATE.test(input.toDay) || input.toDay < input.fromDay) issues.push({ field: "toDay", code: "invalid_date" });
  if (input.bayId && !UUID.test(input.bayId)) issues.push({ field: "bayId", code: "invalid" });
  if (input.part && !DAY_PARTS.includes(input.part)) issues.push({ field: "part", code: "invalid" });
  if (issues.length) throw validationError(issues);
  return db.transaction(async (tx) => {
    if (input.bayId) {
      const [b] = await tx.select({ id: bays.id }).from(bays).where(eq(bays.id, input.bayId)).limit(1);
      if (!b) throw validationError([{ field: "bayId", code: "invalid" }]);
    }
    const [row] = await tx
      .insert(bayClosures)
      .values({ bayId: input.bayId, fromDay: input.fromDay, toDay: input.toDay, part: input.part, reason: input.reason?.trim() || null, createdBy: actor.user.id })
      .returning();
    // Bookings already there stay: staff move them (the Terminarz flags them).
    const clashing = await tx
      .select({ id: appointments.id })
      .from(appointments)
      .where(
        and(
          eq(appointments.status, "scheduled"),
          lte(appointments.day, input.toDay),
          gte(appointments.endDay, input.fromDay),
          input.bayId ? eq(appointments.bayId, input.bayId) : undefined,
        ),
      );
    await recordAudit(tx, auditContext(actor), { entity: "bay_closure", entityId: row.id, action: "create", after: row });
    return { closure: row, clashing: clashing.length };
  });
}

export async function removeClosure(actor: Actor, id: string) {
  assertAdmin(actor);
  if (!UUID.test(id)) throw new DomainError("not_found");
  await db.transaction(async (tx) => {
    const [row] = await tx.delete(bayClosures).where(eq(bayClosures.id, id)).returning();
    if (!row) throw new DomainError("not_found");
    await recordAudit(tx, auditContext(actor), { entity: "bay_closure", entityId: id, action: "delete", before: row });
  });
}

// ---------------------------------------------------------------------- bays

export async function listBays() {
  return db.select().from(bays).orderBy(desc(bays.active), asc(bays.sortOrder), asc(bays.name));
}

/** Stanowiska (US-S08): name, type, order, in use or not. Admin. */
export async function saveBay(actor: Actor, input: { id?: string | null; name: string; type: string; active: boolean; sortOrder: number }) {
  assertAdmin(actor);
  const name = input.name.trim().slice(0, 60);
  const issues: FieldIssue[] = [];
  if (!name) issues.push({ field: "name", code: "required" });
  if (input.type !== "mechanical" && input.type !== "bodywork") issues.push({ field: "type", code: "invalid" });
  if (!Number.isInteger(input.sortOrder)) issues.push({ field: "sortOrder", code: "invalid" });
  if (issues.length) throw validationError(issues);
  const values = { name, type: input.type as BayType, active: input.active, sortOrder: input.sortOrder };
  return db.transaction(async (tx) => {
    if (input.id) {
      if (!UUID.test(input.id)) throw new DomainError("not_found");
      const [before] = await tx.select().from(bays).where(eq(bays.id, input.id)).for("update").limit(1);
      if (!before) throw new DomainError("not_found");
      const [row] = await tx.update(bays).set({ ...values }).where(eq(bays.id, input.id)).returning();
      await recordAudit(tx, auditContext(actor), { entity: "bay", entityId: row.id, action: "update", before, after: row });
      return row;
    }
    const [row] = await tx.insert(bays).values({ ...values, createdBy: actor.user.id }).returning();
    await recordAudit(tx, auditContext(actor), { entity: "bay", entityId: row.id, action: "create", after: row });
    return row;
  });
}

// ------------------------------------------------------------------- queries

const bookingRow = {
  appointment: appointments,
  customerFirst: users.firstName,
  customerLast: users.lastName,
  customerPhone: users.phone,
  make: vehicles.make,
  model: vehicles.model,
  plate: vehicles.plate,
};

/** Terminarz for one day (US-S01): bays with their bookings per half-day, closures, the unassigned and cancelled. */
export async function dayBoard(actor: Actor, day: string) {
  assertStaff(actor);
  if (!DATE.test(day)) throw new DomainError("not_found");
  const c = await bookingConfig();
  const [bayRows, rows, closures] = await Promise.all([
    listBays(),
    db
      .select(bookingRow)
      .from(appointments)
      .innerJoin(users, eq(users.id, appointments.customerId))
      .innerJoin(vehicles, eq(vehicles.id, appointments.vehicleId))
      .where(
        and(
          lte(appointments.day, day),
          gte(appointments.endDay, day),
          inArray(appointments.status, ["scheduled", "checked_in", "no_show", "cancelled"]),
        ),
      )
      .orderBy(asc(appointments.day), asc(appointments.part), asc(appointments.createdAt)),
    db
      .select()
      .from(bayClosures)
      .where(and(lte(bayClosures.fromDay, day), gte(bayClosures.toDay, day))),
  ]);
  return {
    config: c,
    open: c.enabled ? isOpenDay(day, c.days) : true,
    bays: bayRows.filter((b) => b.active || rows.some((r) => r.appointment.bayId === b.id)),
    // Cancelled ones are listed for the day they started only.
    bookings: rows.filter((r) => r.appointment.status !== "cancelled"),
    cancelled: rows.filter((r) => r.appointment.status === "cancelled" && r.appointment.day === day),
    closures,
  };
}

/** The week strip: arrivals and how full each day is. */
export async function weekStrip(actor: Actor, fromDay: string, days = 7) {
  assertStaff(actor);
  const c = await bookingConfig();
  const toDay = addDaysToDay(fromDay, days - 1);
  const cap = await capacity(db, fromDay, toDay);
  const arrivals = await db
    .select({ day: appointments.day, n: sql<number>`count(*)::int` })
    .from(appointments)
    .where(and(eq(appointments.status, "scheduled"), gte(appointments.day, fromDay), lte(appointments.day, toDay)))
    .groupBy(appointments.day);
  return Array.from({ length: days }, (_, i) => {
    const day = addDaysToDay(fromDay, i);
    return {
      day,
      open: c.enabled ? isOpenDay(day, c.days) : true,
      arrivals: arrivals.find((a) => a.day === day)?.n ?? 0,
      load: dayLoad(day, cap.bays, cap.bookings, cap.closures),
    };
  });
}

export async function appointmentForStaff(actor: Actor, id: string) {
  assertStaff(actor);
  if (!UUID.test(id)) throw new DomainError("not_found");
  const [row] = await db
    .select({ ...bookingRow, bayName: bays.name })
    .from(appointments)
    .innerJoin(users, eq(users.id, appointments.customerId))
    .innerJoin(vehicles, eq(vehicles.id, appointments.vehicleId))
    .leftJoin(bays, eq(bays.id, appointments.bayId))
    .where(eq(appointments.id, id))
    .limit(1);
  if (!row) throw new DomainError("not_found");
  return { ...row, config: await bookingConfig(), bays: (await listBays()).filter((b) => b.active) };
}

/** The customer's own bookings still ahead (Terminy). */
export async function customerAppointments(actor: Actor) {
  if (actor.user.role !== "customer") throw new DomainError("forbidden");
  const c = await bookingConfig();
  const rows = await db
    .select({ appointment: appointments, vehicle: vehicles })
    .from(appointments)
    .innerJoin(vehicles, eq(vehicles.id, appointments.vehicleId))
    .where(and(eq(appointments.customerId, actor.user.id), eq(appointments.status, "scheduled"), gte(appointments.endDay, warsawDay(now()))))
    .orderBy(asc(appointments.day), asc(appointments.part));
  return rows.map((r) => ({
    ...r,
    startsAt: startOf(c, r.appointment),
    canChange: c.enabled && canCustomerChange(c, r.appointment),
  }));
}

/** One booking for its customer (the reschedule screen, .ics). */
export async function customerAppointment(actor: Actor, id: string) {
  if (actor.user.role !== "customer" || !UUID.test(id)) throw new DomainError("not_found");
  const [row] = await db
    .select({ appointment: appointments, vehicle: vehicles })
    .from(appointments)
    .innerJoin(vehicles, eq(vehicles.id, appointments.vehicleId))
    .where(and(eq(appointments.id, id), eq(appointments.customerId, actor.user.id)))
    .limit(1);
  if (!row) throw new DomainError("not_found");
  const c = await bookingConfig();
  return { ...row, startsAt: startOf(c, row.appointment), canChange: c.enabled && canCustomerChange(c, row.appointment) };
}

/** "Dziś przyjazdy" on Szukaj. */
export async function arrivalsToday(actor: Actor) {
  assertStaff(actor);
  const [{ n }] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(appointments)
    .where(and(eq(appointments.status, "scheduled"), eq(appointments.day, warsawDay(now()))));
  return n;
}

/** The car's next booking, for its page and check-in. */
export async function nextAppointmentForVehicle(vehicleId: string) {
  const [row] = await db
    .select()
    .from(appointments)
    .where(and(eq(appointments.vehicleId, vehicleId), eq(appointments.status, "scheduled"), gte(appointments.endDay, warsawDay(now()))))
    .orderBy(asc(appointments.day), asc(appointments.part))
    .limit(1);
  return row ?? null;
}

export type PlannedArrival = {
  kind: "booking" | "request";
  id: string;
  /** When the car is due: the drop-off time of a booking, the confirmed time of a request. */
  at: Date;
  day: string;
  part: DayPart | null;
  endDay: string | null;
  vehicleId: string;
  make: string;
  model: string;
  plate: string | null;
  customerId: string;
  customerFirst: string;
  customerLast: string;
  vip: boolean;
  what: string;
  category: string | null;
  bayName: string | null;
  /** The day passed and the car never came: check it in or mark a no-show. */
  missed: boolean;
};

/**
 * Cars expected at the workshop (US-S01): every booking still to arrive
 * (including ones whose day passed without the car) and, when booking is
 * off, the dates staff confirmed on requests — unless the car is already in.
 */
export async function plannedArrivals(actor: Actor): Promise<PlannedArrival[]> {
  assertStaff(actor);
  const c = await bookingConfig();
  const today = warsawDay(now());
  const [booked, confirmed, inside, categories] = await Promise.all([
    db
      .select({
        a: appointments,
        make: vehicles.make,
        model: vehicles.model,
        plate: vehicles.plate,
        customerFirst: users.firstName,
        customerLast: users.lastName,
        vip: customerProfiles.vip,
        bayName: bays.name,
      })
      .from(appointments)
      .innerJoin(vehicles, eq(vehicles.id, appointments.vehicleId))
      .innerJoin(users, eq(users.id, appointments.customerId))
      .leftJoin(customerProfiles, eq(customerProfiles.userId, users.id))
      .leftJoin(bays, eq(bays.id, appointments.bayId))
      .where(eq(appointments.status, "scheduled")),
    db
      .select({
        r: customerRequests,
        make: vehicles.make,
        model: vehicles.model,
        plate: vehicles.plate,
        customerFirst: users.firstName,
        customerLast: users.lastName,
        vip: customerProfiles.vip,
      })
      .from(customerRequests)
      .innerJoin(vehicles, eq(vehicles.id, customerRequests.vehicleId))
      .innerJoin(users, eq(users.id, customerRequests.customerId))
      .leftJoin(customerProfiles, eq(customerProfiles.userId, users.id))
      .where(
        and(
          eq(customerRequests.type, "appointment"),
          eq(customerRequests.outcome, "booked"),
          gte(customerRequests.appointmentAt, warsawTime(today, "00:00")),
          // A date that also took a bay is listed once, as the booking.
          sql`not exists (select 1 from ${appointments} where ${appointments.requestId} = ${customerRequests.id})`,
        ),
      ),
    // Cars already in: a request's car checked in after the date was confirmed has arrived.
    db
      .select({ vehicleId: visits.vehicleId, checkedInAt: visits.checkedInAt })
      .from(visits)
      .where(and(ne(visits.status, "cancelled"), eq(visits.isBackfill, false), gte(visits.checkedInAt, warsawTime(addDaysToDay(today, -60), "00:00")))),
    db.select({ id: serviceCategories.id, name: serviceCategories.name }).from(serviceCategories),
  ]);
  const categoryName = (id: string | null) => (id ? (categories.find((x) => x.id === id)?.name ?? id) : null);
  const out: PlannedArrival[] = booked.map(({ a, ...r }) => ({
    kind: "booking",
    id: a.id,
    at: startOf(c, a),
    day: a.day,
    part: a.part,
    endDay: a.endDay !== a.day ? a.endDay : null,
    vehicleId: a.vehicleId,
    make: r.make,
    model: r.model,
    plate: r.plate,
    customerId: a.customerId,
    customerFirst: r.customerFirst,
    customerLast: r.customerLast,
    vip: !!r.vip,
    what: a.what,
    category: categoryName(a.categoryId),
    bayName: r.bayName,
    missed: a.day < today,
  }));
  for (const { r, ...v } of confirmed) {
    if (!r.vehicleId || !r.appointmentAt) continue;
    const arrived = inside.some((x) => x.vehicleId === r.vehicleId && r.closedAt && x.checkedInAt >= r.closedAt);
    if (arrived) continue;
    out.push({
      kind: "request",
      id: r.id,
      at: r.appointmentAt,
      day: warsawDay(r.appointmentAt),
      part: null,
      endDay: null,
      vehicleId: r.vehicleId,
      make: v.make,
      model: v.model,
      plate: v.plate,
      customerId: r.customerId,
      customerFirst: v.customerFirst,
      customerLast: v.customerLast,
      vip: !!v.vip,
      what: r.payload.what ?? "",
      category: null,
      bayName: null,
      missed: false,
    });
  }
  return out;
}

/** Appointment requests still waiting for a date (a hint under the planned arrivals). */
export async function requestsWithoutDate(actor: Actor) {
  assertStaff(actor);
  const [{ n }] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(customerRequests)
    .where(and(eq(customerRequests.type, "appointment"), ne(customerRequests.status, "closed")));
  return n;
}

/** Appointments made from these requests (so Terminy lists each date once). */
export async function appointmentRequestIds(customerId: string) {
  const rows = await db
    .select({ requestId: appointments.requestId })
    .from(appointments)
    .where(and(eq(appointments.customerId, customerId), eq(appointments.source, "request")));
  return new Set(rows.map((r) => r.requestId).filter((x): x is string => !!x));
}
