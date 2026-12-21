import { and, asc, desc, eq, gte, inArray, isNull, ne, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { addDaysToDay, warsawDay, warsawTime } from "@/lib/calendar";
import { assertStaff, type Actor } from "../authz/actor";
import { assertCustomerData, seesCustomerData } from "../authz/privacy";
import { now } from "../clock";
import { getConsents } from "../consents/service";
import { db } from "../db/client";
import {
  appointments,
  campaigns,
  contactLogs,
  customerProfiles,
  customerRequests,
  messageTemplates,
  outboundMessages,
  recommendations,
  reminderNotifications,
  reminders,
  serviceActions,
  users,
  vehicles,
  visits,
} from "../db/schema";
import { DomainError } from "../errors";
import { SECRET_TEMPLATE_KEYS } from "../messaging/template-defaults";

export type CallRow = {
  kind: "reminder" | "recommendation";
  id: string;
  title: string;
  /** Effective due day (date or projected mileage), if any. */
  due: string | null;
  dueKm: number | null;
  state: string;
  severity?: string;
  vip: boolean;
  /** Waiting for the VIP call before the automatic message. */
  vipCall: boolean;
  /** Why no automatic message went out ("no_consent", "no_channel"). */
  skippedReason: string | null;
  customer: { id: string; name: string; phone: string | null };
  vehicle: { id: string; label: string; plate: string | null };
  assignedTo: string | null;
  lastContact: { outcome: string; at: Date; employee: string; callbackOn: string | null; note: string | null } | null;
  consents: { service_reminders: boolean; marketing_sms: boolean; marketing_email: boolean };
  /** The later day it comes back on the list: a call-back date, or the end of "Odłóż o miesiąc". */
  scheduledOn: string | null;
};

/**
 * "Do kontaktu" call list (spec §5): due and overdue reminders, VIP calls
 * waiting before the first notice, reminders no message can reach (no
 * consent or channel) from their first notice, open urgent recommendations —
 * VIPs first, then by due date. Snoozed rows and call-backs set for later
 * are hidden — with `scheduled`, only those are listed ("Zaplanowane", owner
 * 15.12.2026: a call-back set for later must not just vanish), by that day.
 */
export async function callList(actor: Actor, opts: { mine?: boolean; scheduled?: boolean } = {}): Promise<CallRow[]> {
  assertStaff(actor);
  assertCustomerData(actor);
  const today = warsawDay(now());
  const owner = alias(users, "owner");
  // Only the reminder's current cycle (due date) counts.
  const vipCallPending = sql<boolean>`exists (select 1 from ${reminderNotifications} n where n.reminder_id = ${reminders.id} and n.cycle = ${reminders.cycle} and n.step = 'vip_call')
    and not exists (select 1 from ${reminderNotifications} n where n.reminder_id = ${reminders.id} and n.cycle = ${reminders.cycle} and n.step = 'first')`;
  // No consent or no channel: the reminder lives "in the app and on the call list only" (spec §5), from the first notice.
  const unreachable = sql<boolean>`exists (select 1 from ${reminderNotifications} n where n.reminder_id = ${reminders.id} and n.cycle = ${reminders.cycle} and n.decision = 'skipped' and n.reason in ('no_consent', 'no_channel'))`;
  const rem = await db
    .select({
      r: reminders,
      vehicle: { id: vehicles.id, make: vehicles.make, model: vehicles.model, nickname: vehicles.nickname, plate: vehicles.plate },
      owner: { id: owner.id, firstName: owner.firstName, lastName: owner.lastName, phone: owner.phone },
      vip: customerProfiles.vip,
      vipCall: vipCallPending,
      skipped: sql<string | null>`(select n.reason from ${reminderNotifications} n where n.reminder_id = ${reminders.id} and n.cycle = ${reminders.cycle} and n.decision = 'skipped' and n.reason in ('no_consent', 'no_channel') order by n.created_at desc limit 1)`,
    })
    .from(reminders)
    .innerJoin(vehicles, eq(vehicles.id, reminders.vehicleId))
    .innerJoin(owner, eq(owner.id, vehicles.currentOwnerId))
    .innerJoin(customerProfiles, eq(customerProfiles.userId, owner.id))
    .where(
      and(
        eq(vehicles.status, "active"),
        ne(owner.status, "deactivated"),
        isNull(reminders.customerReportedDoneAt),
        opts.scheduled ? undefined : or(isNull(reminders.snoozedUntil), sql`${reminders.snoozedUntil} <= ${today}`),
        or(inArray(reminders.state, ["due", "overdue"]), and(eq(reminders.state, "due_soon"), or(vipCallPending, unreachable))),
        opts.mine ? eq(reminders.assignedTo, actor.user.id) : undefined,
      ),
    );
  const recs = await db
    .select({
      rec: recommendations,
      vehicle: { id: vehicles.id, make: vehicles.make, model: vehicles.model, nickname: vehicles.nickname, plate: vehicles.plate },
      owner: { id: owner.id, firstName: owner.firstName, lastName: owner.lastName, phone: owner.phone },
      vip: customerProfiles.vip,
    })
    .from(recommendations)
    .innerJoin(vehicles, eq(vehicles.id, recommendations.vehicleId))
    .innerJoin(owner, eq(owner.id, vehicles.currentOwnerId))
    .innerJoin(customerProfiles, eq(customerProfiles.userId, owner.id))
    .where(
      and(
        eq(vehicles.status, "active"),
        ne(owner.status, "deactivated"),
        eq(recommendations.severity, "urgent"),
        eq(recommendations.status, "open"),
        opts.scheduled ? undefined : or(isNull(recommendations.snoozedUntil), sql`${recommendations.snoozedUntil} <= ${today}`),
        opts.mine ? eq(recommendations.assignedTo, actor.user.id) : undefined,
      ),
    );

  const reminderIds = rem.map((r) => r.r.id);
  const recIds = recs.map((r) => r.rec.id);
  const employee = alias(users, "employee");
  const logs =
    reminderIds.length || recIds.length
      ? await db
          .select({ log: contactLogs, employee: employee.firstName })
          .from(contactLogs)
          .innerJoin(employee, eq(employee.id, contactLogs.employeeId))
          .where(
            or(
              reminderIds.length ? inArray(contactLogs.reminderId, reminderIds) : undefined,
              recIds.length ? inArray(contactLogs.recommendationId, recIds) : undefined,
            ),
          )
          .orderBy(desc(contactLogs.at))
      : [];
  // Only calls with the row's customer: a car's earlier owner's notes and call-backs don't carry over.
  const latest = (key: "reminderId" | "recommendationId", id: string, customerId: string) => {
    const l = logs.find((x) => x.log[key] === id && x.log.customerId === customerId);
    return l ? { outcome: l.log.outcome, at: l.log.at, employee: l.employee, callbackOn: l.log.callbackOn, note: l.log.note } : null;
  };
  const customerIds = [...new Set([...rem.map((r) => r.owner.id), ...recs.map((r) => r.owner.id)])];
  const consentMap = new Map(await Promise.all(customerIds.map(async (id) => [id, await getConsents(id)] as const)));
  const consentsOf = (id: string) => {
    const c = consentMap.get(id)!;
    return { service_reminders: c.service_reminders.granted, marketing_sms: c.marketing_sms.granted, marketing_email: c.marketing_email.granted };
  };
  const label = (v: { make: string; model: string; nickname: string | null }) => v.nickname || `${v.make} ${v.model}`;
  // The later of a call-back ahead and a snooze ahead: when the row is back on the list.
  const scheduledOn = (callbackOn: string | null | undefined, snoozedUntil: string | null) => {
    const ahead = [callbackOn, snoozedUntil].filter((d): d is string => !!d && d > today).sort();
    return ahead[ahead.length - 1] ?? null;
  };

  const rows: CallRow[] = [
    ...rem.map((x) => {
      const due = [x.r.dueDate, x.r.projectedDueDate].filter((d): d is string => !!d).sort()[0] ?? null;
      const lastContact = latest("reminderId", x.r.id, x.owner.id);
      return {
        kind: "reminder" as const,
        id: x.r.id,
        title: x.r.title,
        due,
        dueKm: x.r.dueKm,
        state: x.r.state,
        vip: x.vip,
        vipCall: !!x.vipCall,
        skippedReason: x.skipped,
        customer: { id: x.owner.id, name: `${x.owner.firstName} ${x.owner.lastName}`.trim(), phone: x.owner.phone },
        vehicle: { id: x.vehicle.id, label: label(x.vehicle), plate: x.vehicle.plate },
        assignedTo: x.r.assignedTo,
        lastContact,
        consents: consentsOf(x.owner.id),
        scheduledOn: scheduledOn(lastContact?.callbackOn, x.r.snoozedUntil),
      };
    }),
    ...recs.map((x) => ({
      kind: "recommendation" as const,
      id: x.rec.id,
      title: x.rec.title,
      due: x.rec.dueDate,
      dueKm: x.rec.dueKm,
      state: "urgent",
      severity: x.rec.severity,
      vip: x.vip,
      vipCall: false,
      skippedReason: null,
      customer: { id: x.owner.id, name: `${x.owner.firstName} ${x.owner.lastName}`.trim(), phone: x.owner.phone },
      vehicle: { id: x.vehicle.id, label: label(x.vehicle), plate: x.vehicle.plate },
      assignedTo: x.rec.assignedTo,
      lastContact: latest("recommendationId", x.rec.id, x.owner.id),
      consents: consentsOf(x.owner.id),
      scheduledOn: scheduledOn(latest("recommendationId", x.rec.id, x.owner.id)?.callbackOn, x.rec.snoozedUntil),
    })),
  ];
  if (opts.scheduled) return rows.filter((r) => r.scheduledOn).sort((a, b) => a.scheduledOn!.localeCompare(b.scheduledOn!));
  return rows
    .filter((r) => !r.scheduledOn)
    .sort((a, b) => Number(b.vip) - Number(a.vip) || (a.due ?? "9999").localeCompare(b.due ?? "9999"));
}

/** Open customer requests, oldest first (spec §9). */
export async function openRequests(actor: Actor, opts: { mine?: boolean } = {}) {
  assertStaff(actor);
  assertCustomerData(actor);
  return db
    .select({
      request: customerRequests,
      customer: { id: users.id, firstName: users.firstName, lastName: users.lastName, phone: users.phone },
      vehicle: { id: vehicles.id, make: vehicles.make, model: vehicles.model, plate: vehicles.plate },
    })
    .from(customerRequests)
    .innerJoin(users, eq(users.id, customerRequests.customerId))
    .leftJoin(vehicles, eq(vehicles.id, customerRequests.vehicleId))
    .where(and(inArray(customerRequests.status, ["new", "in_progress"]), opts.mine ? eq(customerRequests.assignedTo, actor.user.id) : undefined))
    .orderBy(customerRequests.createdAt);
}

/** [PROPOZYCJA] How long a confirmed date the car never came for stays listed (to cancel it, or move it). */
export const MISSED_DATE_DAYS = 14;

/**
 * Dates confirmed on requests (spec §8, online booking off), soonest first,
 * so a call to cancel or move one finds it: those still ahead and those that
 * passed lately without the car (`missed`). A car that came in since the
 * date was confirmed has arrived; a date that took a bay is in the Terminarz.
 */
export async function confirmedDates(actor: Actor, opts: { mine?: boolean } = {}) {
  assertStaff(actor);
  assertCustomerData(actor);
  const today = warsawDay(now());
  const rows = await db
    .select({
      request: customerRequests,
      customer: { id: users.id, firstName: users.firstName, lastName: users.lastName, phone: users.phone },
      vehicle: { id: vehicles.id, make: vehicles.make, model: vehicles.model, nickname: vehicles.nickname, plate: vehicles.plate },
      arrived: sql<boolean>`exists (select 1 from ${visits} v where v.vehicle_id = ${customerRequests.vehicleId}
        and v.status <> 'cancelled' and v.is_backfill = false and v.checked_in_at >= ${customerRequests.closedAt})`,
    })
    .from(customerRequests)
    .innerJoin(users, eq(users.id, customerRequests.customerId))
    .innerJoin(vehicles, eq(vehicles.id, customerRequests.vehicleId))
    .where(
      and(
        eq(customerRequests.type, "appointment"),
        eq(customerRequests.status, "closed"),
        eq(customerRequests.outcome, "booked"),
        gte(customerRequests.appointmentAt, warsawTime(addDaysToDay(today, -MISSED_DATE_DAYS), "00:00")),
        sql`not exists (select 1 from ${appointments} a where a.request_id = ${customerRequests.id})`,
        opts.mine ? eq(customerRequests.assignedTo, actor.user.id) : undefined,
      ),
    )
    .orderBy(asc(customerRequests.appointmentAt));
  const startOfToday = warsawTime(today, "00:00");
  return rows.filter((r) => !r.arrived).map(({ arrived: _a, ...r }) => ({ ...r, at: r.request.appointmentAt!, missed: r.request.appointmentAt! < startOfToday }));
}

/** Failed messages nobody has dealt with, and invites that bounced (spec §9). */
export async function problems(actor: Actor) {
  assertStaff(actor);
  assertCustomerData(actor);
  const [failed, bounced] = await Promise.all([
    db
      .select({
        id: outboundMessages.id,
        channel: outboundMessages.channel,
        templateKey: outboundMessages.templateKey,
        to: outboundMessages.to,
        error: outboundMessages.error,
        body: outboundMessages.bodyRendered,
        at: outboundMessages.createdAt,
        label: sql<string | null>`coalesce(${campaigns.name}, ${messageTemplates.labelPl})`,
        customer: { id: users.id, firstName: users.firstName, lastName: users.lastName, role: users.role },
      })
      .from(outboundMessages)
      .leftJoin(users, eq(users.id, outboundMessages.userId))
      .leftJoin(messageTemplates, and(eq(messageTemplates.key, outboundMessages.templateKey), eq(messageTemplates.channel, outboundMessages.channel)))
      .leftJoin(campaigns, eq(campaigns.id, outboundMessages.campaignId))
      .where(
        and(
          eq(outboundMessages.status, "failed"),
          isNull(outboundMessages.handledAt),
          // A mileage question that didn't arrive is not worth a call: the next one comes in a few months.
          or(isNull(outboundMessages.templateKey), ne(outboundMessages.templateKey, "mileage_request")),
        ),
      )
      .orderBy(desc(outboundMessages.createdAt))
      .limit(100),
    db
      .select({ id: users.id, firstName: users.firstName, lastName: users.lastName, phone: users.phone, email: users.email, sentAt: customerProfiles.inviteSentAt })
      .from(customerProfiles)
      .innerJoin(users, eq(users.id, customerProfiles.userId))
      .where(eq(customerProfiles.inviteStatus, "bounced")),
  ]);
  return {
    // Sign-in codes and invite links never show to staff (assumption A-22).
    failed: failed.map((m) => (m.templateKey && SECRET_TEMPLATE_KEYS.has(m.templateKey) ? { ...m, body: null } : m)),
    bounced,
  };
}

/**
 * "Umów wizytę" for the signed-in customer: their cars and the pre-filled
 * reason from a reminder, recommendation or campaign (spec §8). Ownership is
 * checked here; ids from the link that don't belong to them are ignored.
 */
export async function bookingContext(
  actor: Actor,
  q: { reminderId?: string | null; recommendationId?: string | null; campaignId?: string | null; vehicleId?: string | null },
) {
  if (actor.user.role !== "customer") throw new DomainError("forbidden");
  const UUID = /^[0-9a-f-]{36}$/i;
  const cars = await db
    .select({ id: vehicles.id, make: vehicles.make, model: vehicles.model, nickname: vehicles.nickname, plate: vehicles.plate })
    .from(vehicles)
    .where(and(eq(vehicles.currentOwnerId, actor.user.id), eq(vehicles.status, "active")));
  const carIds = cars.map((c) => c.id);
  let what = "";
  let vehicleId = q.vehicleId && carIds.includes(q.vehicleId) ? q.vehicleId : (cars[0]?.id ?? null);
  let reminderId: string | null = null;
  let recommendationId: string | null = null;
  let campaignId: string | null = null;
  if (q.reminderId && UUID.test(q.reminderId) && carIds.length) {
    const [r] = await db.select().from(reminders).where(and(eq(reminders.id, q.reminderId), inArray(reminders.vehicleId, carIds))).limit(1);
    if (r) {
      what = r.title;
      vehicleId = r.vehicleId;
      reminderId = r.id;
    }
  }
  if (q.recommendationId && UUID.test(q.recommendationId) && carIds.length) {
    const [r] = await db.select().from(recommendations).where(and(eq(recommendations.id, q.recommendationId), inArray(recommendations.vehicleId, carIds))).limit(1);
    if (r) {
      what = r.title;
      vehicleId = r.vehicleId;
      recommendationId = r.id;
    }
  }
  if (q.campaignId && UUID.test(q.campaignId)) {
    const [c] = await db.select({ id: campaigns.id, name: campaigns.name, extras: campaigns.extras }).from(campaigns).where(eq(campaigns.id, q.campaignId)).limit(1);
    if (c) {
      campaignId = c.id;
      const action = c.extras.serviceActionId
        ? (await db.select({ name: serviceActions.namePl }).from(serviceActions).where(eq(serviceActions.id, c.extras.serviceActionId)).limit(1))[0]
        : null;
      what = what || action?.name || c.name;
    }
  }
  // "Umów wizytę" from a car's page (owner 22.12.2026: one button, not one per reminder): what is due on it.
  let reminderIds: string[] = reminderId ? [reminderId] : [];
  if (!reminderId && !recommendationId && !campaignId && q.vehicleId && vehicleId === q.vehicleId) {
    const due = await db
      .select({ id: reminders.id, title: reminders.title })
      .from(reminders)
      .where(and(eq(reminders.vehicleId, vehicleId), inArray(reminders.state, ["due_soon", "due", "overdue"])))
      .orderBy(asc(reminders.dueDate))
      .limit(10);
    reminderIds = due.map((r) => r.id);
    what = [...new Set(due.map((r) => r.title))].join(", ");
  }
  return { cars, vehicleId, what, reminderId, reminderIds, recommendationId, campaignId };
}

/** Logged calls with one customer, newest first (customer card). */
export async function contactLogFor(actor: Actor, customerId: string) {
  assertStaff(actor);
  assertCustomerData(actor);
  const employee = alias(users, "employee");
  return db
    .select({ log: contactLogs, employee: employee.firstName, reminder: reminders.title, recommendation: recommendations.title })
    .from(contactLogs)
    .innerJoin(employee, eq(employee.id, contactLogs.employeeId))
    .leftJoin(reminders, eq(reminders.id, contactLogs.reminderId))
    .leftJoin(recommendations, eq(recommendations.id, contactLogs.recommendationId))
    .where(eq(contactLogs.customerId, customerId))
    .orderBy(desc(contactLogs.at))
    .limit(30);
}

/** Counts for the staff home and the navigation badge. */
export async function toContactCounts(actor: Actor) {
  // The workshop view has no Do kontaktu: nothing to count.
  if (!seesCustomerData(actor)) return { calls: 0, requests: 0, problems: 0 };
  const [calls, requests, p] = await Promise.all([callList(actor), openRequests(actor), problems(actor)]);
  return { calls: calls.length, requests: requests.length, problems: p.failed.length + p.bounced.length };
}
