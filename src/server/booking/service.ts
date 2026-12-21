import { and, asc, desc, eq, gt, gte, inArray, lte, ne, sql } from "drizzle-orm";
import {
  availability,
  BOOKING_SERVICES,
  bayIsFree,
  DAY_PARTS,
  dayLoad,
  dropOffHours,
  freeBay,
  isBookingService,
  isOpenDay,
  needKey,
  partForTime,
  requirementsFor,
  span,
  TIME_RE,
  type BayType,
  type CapacityBay,
  type DayPart,
  type HalfDay,
  type Need,
} from "@/lib/booking";
import { addDaysToDay, warsawClock, warsawDay, warsawTime } from "@/lib/calendar";
import { formatHour } from "@/lib/format";
import { vehicleLabel } from "@/lib/vehicle";
import { recordAudit } from "../audit/log";
import { assertAdmin, assertStaff, auditContext, type Actor } from "../authz/actor";
import { seesCustomerData, visibleLastName } from "../authz/privacy";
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
import { ACTIVE_STATUSES } from "../visits/rules";

/**
 * Online booking against bay capacity (phase 3, package US-C03, US-S01/S08).
 *
 * Customers choose what they need (several services, owner 02.11.2026), a day
 * and the hour they bring the car — or "jeszcze nie wiem — w godzinach
 * otwarcia". Capacity is counted in half-days: the booking takes the first
 * free bay of the right type for as long as the longest chosen service needs
 * (settings; customers never see it). Staff book, move, cancel and mark
 * no-shows from the Terminarz, and may book without a bay. Until the admin
 * sets the booking days ([BRAK]), customers send a request instead.
 */

export type Appointment = typeof appointments.$inferSelect;

/** Bookings that hold their bay. */
const HOLDING = ["scheduled", "checked_in"] as const;
const UUID = /^[0-9a-f-]{36}$/i;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

export async function bookingConfig(conn: DbOrTx = db) {
  const s = await getSettings("booking", conn);
  return { ...s, enabled: s.days.length > 0 };
}
type Config = Awaited<ReturnType<typeof bookingConfig>>;
type Hours = Pick<Config, "openFrom" | "openTo">;

/** When the car is due: its hour, or opening time when the customer doesn't know yet. */
const startOf = (c: Hours, a: { day: string; arrivalTime: string | null }) => warsawTime(a.day, a.arrivalTime ?? c.openFrom);
/** "09:00", or the opening hours when no hour was given: "08:00–18:00". */
export const arrivalLabel = (c: Hours, time: string | null) => (time ? formatHour(time) : `${formatHour(c.openFrom)}–${formatHour(c.openTo)}`);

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

/** What a day offers for one need: drop-off hours, and whether "jeszcze nie wiem" is possible. */
export type DayOffer = { flexible: boolean; hours: string[] };

/**
 * The customer's picker: the open days in the horizon and, for every
 * combination of bay type and length the services can add up to, which hours
 * of each day still have a free bay. An hour before `splitAt` needs the
 * morning, a later one the afternoon; "jeszcze nie wiem" needs the morning.
 * `excludeId`: the booking being moved does not block itself.
 */
export async function bookingOptions(opts: { excludeId?: string; need?: Need } = {}) {
  const c = await bookingConfig();
  if (!c.enabled) return { enabled: false as const };
  const today = warsawDay(now());
  const earliest = now().getTime() + c.minNoticeHours * 3_600_000;
  const hours = dropOffHours(c.openFrom, c.openTo);
  // Days too soon for the notice aren't listed (they aren't full).
  const lastHour = hours.at(-1) ?? c.openFrom;
  const days: string[] = [];
  for (let d = today; d <= addDaysToDay(today, c.horizonDays); d = addDaysToDay(d, 1)) {
    if (isOpenDay(d, c.days) && warsawTime(d, lastHour).getTime() >= earliest) days.push(d);
  }
  const starts = days.flatMap((day) => DAY_PARTS.map((part) => ({ day, part })));
  // Long jobs starting near the horizon run past it.
  const cap = await capacity(db, today, addDaysToDay(today, c.horizonDays + 120), opts.excludeId);
  const lengths = [...new Set(BOOKING_SERVICES.map((s) => c.halfDays[s]))];
  const needs: Need[] = (["mechanical", "bodywork"] as const).flatMap((type) => lengths.map((halfDays) => ({ type, halfDays })));
  // A booking being moved may hold a length staff set by hand.
  if (opts.need && !needs.some((n) => needKey(n) === needKey(opts.need!))) needs.push(opts.need);
  const offers: Record<string, Record<string, DayOffer>> = {};
  for (const need of needs) {
    const free = availability({ starts, halfDays: need.halfDays, weekdays: c.days, type: need.type, ...cap });
    const byDay: Record<string, DayOffer> = {};
    for (const day of days) {
      const morning = !!free.get(`${day}:0`);
      const afternoon = !!free.get(`${day}:1`);
      const offer = {
        flexible: morning && warsawTime(day, c.openFrom).getTime() >= earliest,
        hours: hours.filter((h) => (h < c.splitAt ? morning : afternoon) && warsawTime(day, h).getTime() >= earliest),
      };
      if (offer.flexible || offer.hours.length) byDay[day] = offer;
    }
    offers[needKey(need)] = byDay;
  }
  return {
    enabled: true as const,
    days,
    hours,
    openFrom: c.openFrom,
    openTo: c.openTo,
    rules: { halfDays: c.halfDays, bodywork: c.bodywork },
    offers,
  };
}

/** The chosen day and hour ("" or null: no hour yet). */
export type ArrivalInput = { day: string; time: string | null };

function validArrival(c: Hours, a: ArrivalInput | null | undefined): FieldIssue[] {
  if (!a || !DATE.test(a.day)) return [{ field: "day", code: "slot_pick" }];
  if (a.time && (!TIME_RE.test(a.time) || a.time < c.openFrom || a.time >= c.openTo)) return [{ field: "time", code: "invalid_time" }];
  return [];
}

/** Customers: an offered day and hour. Staff: any open day from today on. */
function assertArrivalAllowed(c: Config, a: ArrivalInput, staff: boolean) {
  if (!isOpenDay(a.day, c.days)) throw new DomainError("slot_unavailable");
  if (staff) {
    if (a.day < warsawDay(now())) throw validationError([{ field: "day", code: "invalid_date" }]);
    return;
  }
  const t = startOf(c, { day: a.day, arrivalTime: a.time }).getTime();
  if (t < now().getTime() + c.minNoticeHours * 3_600_000 || a.day > addDaysToDay(warsawDay(now()), c.horizonDays)) {
    throw new DomainError("slot_unavailable");
  }
}

/** The capacity need of a booking: from its services; older bookings keep the type of their bay. */
async function needOf(tx: Tx, c: Config, a: Appointment): Promise<Need> {
  if (a.services.length) return { halfDays: a.halfDays, type: requirementsFor(a.services, c).type };
  const [bay] = a.bayId ? await tx.select({ type: bays.type }).from(bays).where(eq(bays.id, a.bayId)).limit(1) : [];
  return { halfDays: a.halfDays, type: bay?.type ?? "mechanical" };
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

/**
 * One car, one booking for the same days: a second one (a double tap, two
 * devices, staff and the customer at once) would hold two bays and send two
 * sets of messages. The existing booking is the one to move. Under lockBooking.
 */
async function assertCarNotBooked(tx: Tx, vehicleId: string, slots: HalfDay[], excludeId?: string) {
  const [other] = await tx
    .select({ id: appointments.id })
    .from(appointments)
    .where(
      and(
        eq(appointments.vehicleId, vehicleId),
        eq(appointments.status, "scheduled"),
        lte(appointments.day, slots[slots.length - 1].day),
        gte(appointments.endDay, slots[0].day),
        excludeId ? ne(appointments.id, excludeId) : undefined,
      ),
    )
    .limit(1);
  if (other) throw new DomainError("validation", { issues: [{ field: "day", code: "already_booked" }], appointmentId: other.id });
}

export type BookingInput = {
  vehicleId: string;
  /** BOOKING_SERVICES keys, one or more. */
  services: string[];
  /** In the customer's own words (optional when services say it all). */
  what?: string | null;
  note?: string | null;
  arrival: ArrivalInput | null;
  reminderId?: string | null;
  /** Everything due on the car "Umów wizytę" came from (owner 22.12.2026); those of another car are dropped. */
  reminderIds?: string[];
  recommendationId?: string | null;
  /** Staff only: "auto", a bay id or "none". */
  bay?: string | null;
  /** Staff only: how many half-days it holds the bay, instead of the services' length. */
  halfDays?: number | null;
};

/**
 * Of the reminder ids a form sent, those of this car. Others are dropped
 * silently: the customer may have picked another car than the page they came from.
 */
export async function vehicleReminderIds(tx: Tx, vehicleId: string, ids: (string | null | undefined)[]) {
  const wanted = [...new Set(ids.filter((id): id is string => !!id && UUID.test(id)))].slice(0, 20);
  if (!wanted.length) return [];
  const rows = await tx
    .select({ id: reminders.id })
    .from(reminders)
    .where(and(inArray(reminders.id, wanted), eq(reminders.vehicleId, vehicleId)));
  const found = new Set(rows.map((r) => r.id));
  return wanted.filter((id) => found.has(id));
}

/** At least one service, or (staff) a description; unknown keys dropped. */
function validServices(services: string[], what: string, staff: boolean): { services: string[]; issues: FieldIssue[] } {
  const chosen = [...new Set(services.filter(isBookingService))];
  const ok = chosen.length > 0 || (staff && !!what);
  return { services: chosen, issues: ok ? [] : [{ field: "services", code: "services_required" }] };
}

/** "Umów wizytę" with a free date (US-C03), or a booking made by staff (US-S01). */
export async function bookAppointment(actor: Actor, input: BookingInput) {
  const staff = actor.user.role !== "customer";
  if (staff) assertStaff(actor);
  const c = await bookingConfig();
  if (!c.enabled) throw new DomainError("booking_disabled");
  const what = input.what?.trim().slice(0, 500) ?? "";
  const { services, issues } = validServices(input.services, what, staff);
  issues.push(...validArrival(c, input.arrival));
  const override = staff && input.halfDays != null ? input.halfDays : null;
  if (override != null && (!Number.isInteger(override) || override < 1 || override > 60)) issues.push({ field: "halfDays", code: "invalid" });
  if (issues.length) throw validationError(issues);
  const arrival = { day: input.arrival!.day, time: input.arrival!.time || null };
  assertArrivalAllowed(c, arrival, staff);
  if (!UUID.test(input.vehicleId)) throw new DomainError("not_found");
  const need = requirementsFor(services, c);
  const halfDays = override ?? need.halfDays;
  const part = partForTime(arrival.time, c.splitAt);

  return db.transaction(async (tx) => {
    await lockBooking(tx);
    const [vehicle] = await tx.select().from(vehicles).where(eq(vehicles.id, input.vehicleId)).limit(1);
    // A customer books only their own cars; anyone else's is "not found".
    if (!vehicle || vehicle.status === "archived" || (!staff && vehicle.currentOwnerId !== actor.user.id)) throw new DomainError("not_found");
    // A car without an owner (staff only get here): attach it to a customer first.
    const customerId = vehicle.currentOwnerId;
    if (!customerId) throw new DomainError("vehicle_no_owner");
    const slots = span({ day: arrival.day, part }, halfDays, c.days);
    await assertCarNotBooked(tx, vehicle.id, slots);
    const bayId = await pickBay(tx, { staff, choice: input.bay, type: need.type, slots });

    const reminderIds = await vehicleReminderIds(tx, vehicle.id, [input.reminderId, ...(input.reminderIds ?? [])]);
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
        customerId,
        vehicleId: vehicle.id,
        bayId,
        day: arrival.day,
        part,
        arrivalTime: arrival.time,
        endDay: last.day,
        endPart: last.part,
        halfDays,
        services,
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
      time: row.arrivalTime,
      path: appointmentPath(row),
      senderId: staff ? actor.user.id : null,
    });
    await recordAudit(tx, auditContext(actor), {
      entity: "appointment",
      entityId: row.id,
      action: "create",
      after: { vehicleId: row.vehicleId, day: row.day, arrivalTime: row.arrivalTime, endDay: row.endDay, endPart: row.endPart, bayId, services, halfDays, source: row.source },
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
  request: {
    id: string;
    customerId: string;
    vehicleId: string;
    services: string[];
    what: string;
    note: string | null;
    reminderIds: string[];
    recommendationId: string | null;
  },
  at: { day: string; time: string },
) {
  const c = await bookingConfig(tx);
  if (!c.enabled) return null;
  await lockBooking(tx);
  const part = partForTime(at.time, c.splitAt);
  const services = request.services.filter(isBookingService);
  const need = requirementsFor(services, c);
  const slots = isOpenDay(at.day, c.days) ? span({ day: at.day, part }, need.halfDays, c.days) : [{ day: at.day, part }];
  const cap = await capacity(tx, slots[0].day, slots[slots.length - 1].day);
  const last = slots[slots.length - 1];
  const [row] = await tx
    .insert(appointments)
    .values({
      customerId: request.customerId,
      vehicleId: request.vehicleId,
      // No free bay: the car is still expected, without one.
      bayId: freeBay(cap.bays, need.type, slots, cap.bookings, cap.closures),
      day: at.day,
      part,
      arrivalTime: at.time,
      endDay: last.day,
      endPart: last.part,
      halfDays: slots.length,
      services,
      what: request.what,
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
export function canCustomerChange(c: Pick<Config, "changeUntilHours" | "openFrom" | "openTo">, a: { day: string; arrivalTime: string | null; status: string }) {
  return a.status === "scheduled" && startOf(c, a).getTime() - now().getTime() >= c.changeUntilHours * 3_600_000;
}

/** Another day or hour (and for staff, another bay). */
export async function rescheduleAppointment(actor: Actor, id: string, input: { arrival: ArrivalInput | null; bay?: string | null }) {
  const staff = actor.user.role !== "customer";
  const c = await bookingConfig();
  if (!c.enabled) throw new DomainError("booking_disabled");
  const issues = validArrival(c, input.arrival);
  if (issues.length) throw validationError(issues);
  const arrival = { day: input.arrival!.day, time: input.arrival!.time || null };
  const part = partForTime(arrival.time, c.splitAt);
  return db.transaction(async (tx) => {
    const a = await lockAppointment(tx, actor, id);
    if (a.status !== "scheduled") throw new DomainError("invalid_state");
    if (!staff && !canCustomerChange(c, a)) throw new DomainError("too_late_to_change");
    assertArrivalAllowed(c, arrival, staff);
    await lockBooking(tx);
    const need = await needOf(tx, c, a);
    const slots = span({ day: arrival.day, part }, need.halfDays, c.days);
    await assertCarNotBooked(tx, a.vehicleId, slots, a.id);
    const bayId = await pickBay(tx, { staff, choice: input.bay, type: need.type, slots, excludeId: a.id });
    const last = slots[slots.length - 1];
    const [row] = await tx
      .update(appointments)
      .set({ day: arrival.day, part, arrivalTime: arrival.time, endDay: last.day, endPart: last.part, bayId })
      .where(eq(appointments.id, a.id))
      .returning();
    await sendAppointmentMessages(tx, {
      customerId: row.customerId,
      vehicleId: row.vehicleId,
      day: row.day,
      time: row.arrivalTime,
      path: appointmentPath(row),
      senderId: staff ? actor.user.id : null,
    });
    await recordAudit(tx, auditContext(actor), {
      entity: "appointment",
      entityId: a.id,
      action: "reschedule",
      before: { day: a.day, arrivalTime: a.arrivalTime, bayId: a.bayId },
      after: { day: row.day, arrivalTime: row.arrivalTime, bayId: row.bayId },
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
    const bayId = await pickBay(tx, { staff: true, choice: bay, type: (await needOf(tx, c, a)).type, slots, excludeId: a.id });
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

/**
 * Anonymisation (RODO, spec §14), inside its transaction: the customer's own
 * words leave every booking, and bookings still ahead are cancelled — their
 * bays free up and the reminders they covered open again. The queued
 * messages are cancelled by the caller with the rest of the customer's.
 */
export async function releaseCustomerAppointments(tx: Tx, customerId: string) {
  const ahead = await tx
    .select()
    .from(appointments)
    .where(and(eq(appointments.customerId, customerId), eq(appointments.status, "scheduled")))
    .for("update");
  await tx.update(appointments).set({ what: "", note: null, cancelReason: null }).where(eq(appointments.customerId, customerId));
  for (const a of ahead) {
    await tx.update(appointments).set({ status: "cancelled", cancelledAt: now(), cancelReason: "anonymised" }).where(eq(appointments.id, a.id));
    await releaseLinked(tx, a);
  }
  return ahead.length;
}

/**
 * A car moved to another customer, inside that transaction: the previous
 * owner's bookings for it still ahead are cancelled, with their day-before
 * messages, and free their bays.
 */
export async function cancelVehicleBookings(tx: Tx, vehicleId: string, customerId: string, reason: string) {
  const ahead = await tx
    .select()
    .from(appointments)
    .where(and(eq(appointments.vehicleId, vehicleId), eq(appointments.customerId, customerId), eq(appointments.status, "scheduled")))
    .for("update");
  for (const a of ahead) {
    await tx.update(appointments).set({ status: "cancelled", cancelledAt: now(), cancelReason: reason }).where(eq(appointments.id, a.id));
    await releaseLinked(tx, a);
    await cancelAppointmentReminders(tx, a.customerId, appointmentPath(a));
  }
  return ahead.length;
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

/** Workshop view: the customer's first name only — no surname, no phone (owner feedback 26.11.2026). */
function maskBookingRow<T extends { customerLast: string; customerPhone: string | null }>(actor: Actor, row: T): T {
  return seesCustomerData(actor) ? row : { ...row, customerLast: "", customerPhone: null };
}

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
    bookings: rows.filter((r) => r.appointment.status !== "cancelled").map((r) => maskBookingRow(actor, r)),
    cancelled: rows.filter((r) => r.appointment.status === "cancelled" && r.appointment.day === day).map((r) => maskBookingRow(actor, r)),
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
  return { ...maskBookingRow(actor, row), config: await bookingConfig(), bays: (await listBays()).filter((b) => b.active) };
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

// ------------------------------------------------- check-in from a booking (F9)

/** The car's live zlecenie while it is in the workshop, else null. */
export async function activeVisitOfVehicle(vehicleId: string, conn: DbOrTx = db): Promise<{ id: string; number: string | null } | null> {
  if (!UUID.test(vehicleId)) return null;
  const [row] = await conn
    .select({ id: visits.id, number: visits.number })
    .from(visits)
    .where(and(eq(visits.vehicleId, vehicleId), inArray(visits.status, ACTIVE_STATUSES), eq(visits.isBackfill, false)))
    .orderBy(desc(visits.checkedInAt))
    .limit(1);
  return row ?? null;
}

/**
 * The booking a live check-in is for: the one opened from the Terminarz or
 * W warsztacie (?rezerwacja=, any day), otherwise the car's latest booking
 * still "scheduled" from today back to booking.checkInAttachDays days — so a
 * car that comes after its day passed ("Termin minął") is linked too — and,
 * failing that, its nearest booking up to as many days ahead: the car came
 * early (owner feedback 15.12.2026). The check-in screen names it and offers
 * "Nie łącz z rezerwacją".
 */
export async function appointmentForCheckIn(vehicleId: string, appointmentId: string | null): Promise<Appointment | null> {
  if (!UUID.test(vehicleId)) return null;
  if (appointmentId && UUID.test(appointmentId)) {
    const [opened] = await db
      .select()
      .from(appointments)
      .where(and(eq(appointments.id, appointmentId), eq(appointments.vehicleId, vehicleId), eq(appointments.status, "scheduled")))
      .limit(1);
    if (opened) return opened;
  }
  const { checkInAttachDays } = await getSettings("booking");
  const today = warsawDay(now());
  const [row] = await db
    .select()
    .from(appointments)
    .where(
      and(
        eq(appointments.vehicleId, vehicleId),
        eq(appointments.status, "scheduled"),
        lte(appointments.day, today),
        gte(appointments.endDay, addDaysToDay(today, -checkInAttachDays)),
      ),
    )
    .orderBy(desc(appointments.day), desc(appointments.part), desc(appointments.createdAt))
    .limit(1);
  if (row) return row;
  const [ahead] = await db
    .select()
    .from(appointments)
    .where(
      and(
        eq(appointments.vehicleId, vehicleId),
        eq(appointments.status, "scheduled"),
        gt(appointments.day, today),
        lte(appointments.day, addDaysToDay(today, checkInAttachDays)),
      ),
    )
    .orderBy(asc(appointments.day), asc(appointments.part), asc(appointments.createdAt))
    .limit(1);
  return ahead ?? null;
}

/**
 * "Połącz ze zleceniem" (Terminarz): the car of a booking still "scheduled"
 * is already in the workshop (it was checked in without the booking). The
 * booking is marked as arrived with that zlecenie, audited in the same transaction.
 */
export async function attachBookingToVisit(actor: Actor, appointmentId: string) {
  assertStaff(actor);
  if (!UUID.test(appointmentId)) throw new DomainError("not_found");
  return db.transaction(async (tx) => {
    const [a] = await tx.select().from(appointments).where(eq(appointments.id, appointmentId)).for("update").limit(1);
    if (!a) throw new DomainError("not_found");
    if (a.status !== "scheduled") throw new DomainError("invalid_state");
    const active = await activeVisitOfVehicle(a.vehicleId, tx);
    if (!active) throw new DomainError("invalid_state");
    await attachVisit(tx, a.id, a.vehicleId, active.id);
    await recordAudit(tx, auditContext(actor), {
      entity: "appointment",
      entityId: a.id,
      action: "attach_visit",
      before: { status: a.status, visitId: a.visitId },
      after: { status: "checked_in", visitId: active.id, number: active.number },
    });
    return { visitId: active.id, number: active.number };
  });
}

export type PlannedArrival = {
  kind: "booking" | "request";
  id: string;
  /** When the car is due: the drop-off time of a booking, the confirmed time of a request. */
  at: Date;
  day: string;
  /** "HH:MM", or null when the customer will come some time during opening hours. */
  time: string | null;
  endDay: string | null;
  services: string[];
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
  /** The car is already in the workshop (a live zlecenie): link the booking instead of checking it in. */
  carInside: boolean;
  activeVisit: { id: string; number: string | null } | null;
};

/**
 * Cars expected at the workshop (US-S01): every booking still to arrive
 * (including ones whose day passed without the car) and, when booking is
 * off, the dates staff confirmed on requests — until linked to a zlecenie.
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
  // Cars in the workshop now: their booking is linked ("Połącz ze zleceniem"), not checked in again.
  const live = await db
    .select({ id: visits.id, vehicleId: visits.vehicleId, number: visits.number })
    .from(visits)
    .where(and(inArray(visits.status, ACTIVE_STATUSES), eq(visits.isBackfill, false)));
  const insideOf = (vehicleId: string) => {
    const v = live.find((x) => x.vehicleId === vehicleId);
    return { carInside: !!v, activeVisit: v ? { id: v.id, number: v.number } : null };
  };
  const out: PlannedArrival[] = booked.map(({ a, ...r }) => ({
    kind: "booking",
    id: a.id,
    at: startOf(c, a),
    day: a.day,
    time: a.arrivalTime,
    endDay: a.endDay !== a.day ? a.endDay : null,
    services: a.services,
    vehicleId: a.vehicleId,
    make: r.make,
    model: r.model,
    plate: r.plate,
    customerId: a.customerId,
    customerFirst: r.customerFirst,
    customerLast: visibleLastName(actor, r.customerLast),
    vip: !!r.vip,
    what: a.what,
    category: categoryName(a.categoryId),
    bayName: r.bayName,
    missed: a.day < today,
    ...insideOf(a.vehicleId),
  }));
  for (const { r, ...v } of confirmed) {
    if (!r.vehicleId || !r.appointmentAt) continue;
    // A date linked at check-in is "arrived" and not listed (outcome filter above). Without the link, a car
    // checked in after the confirmation and already handed over has been served; one still in the workshop
    // stays listed with "Połącz ze zleceniem" — an early arrival must not hide the date (owner 15.12.2026).
    const where = insideOf(r.vehicleId);
    const served = !where.carInside && inside.some((x) => x.vehicleId === r.vehicleId && r.closedAt && x.checkedInAt >= r.closedAt);
    if (served) continue;
    out.push({
      kind: "request",
      id: r.id,
      at: r.appointmentAt,
      day: warsawDay(r.appointmentAt),
      time: warsawClock(r.appointmentAt),
      endDay: null,
      services: r.payload.services ?? [],
      vehicleId: r.vehicleId,
      make: v.make,
      model: v.model,
      plate: v.plate,
      customerId: r.customerId,
      customerFirst: v.customerFirst,
      customerLast: visibleLastName(actor, v.customerLast),
      vip: !!v.vip,
      what: r.payload.what ?? "",
      category: null,
      bayName: null,
      missed: false,
      ...where,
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
