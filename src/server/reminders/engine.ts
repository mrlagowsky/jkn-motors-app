import { and, count, desc, eq, inArray, isNotNull, like, ne, sql } from "drizzle-orm";
import { vehicleLabel } from "@/lib/vehicle";
import { addDaysToDay, nextAllowedSendTime, nextSeasonStart, warsawDay, workingDaysBetween } from "@/lib/calendar";
import { now } from "../clock";
import { hasConsent } from "../consents/service";
import { db, type Tx } from "../db/client";
import {
  contactLogs,
  customerProfiles,
  jobRuns,
  mileageReadings,
  outboundMessages,
  pushSubscriptions,
  reminderNotifications,
  reminders,
  serviceActions,
  users,
  vehicles,
} from "../db/schema";
import { channelLive } from "../messaging/channels";
import { queueMessage } from "../messaging/outbound";
import { channelAllowed, type Channel } from "../notify/prefs";
import { createShortLink } from "../notify/short-links";
import type { Settings } from "../settings/registry";
import { getSettings } from "../settings/service";
import { releaseStaleBookings } from "./lifecycle";

/**
 * Reminder engine (spec §5): projects mileage, moves reminders between
 * states and decides each notice — first (T−30 days or 1 000 km), second
 * (T−7), overdue (T+14) — once per reminder and step. One message per car
 * bundles everything due within 30 days; one reminder message per customer
 * per 7 days; quiet hours; service_reminders consent; VIPs go to the call
 * list first. Every decision is logged in reminder_notifications, per cycle:
 * a new due date (a renewed inspection) starts its notices afresh.
 */

export const OPEN_STATES = ["upcoming", "due_soon", "due", "overdue"] as const;
export type OpenState = (typeof OPEN_STATES)[number];
export type Step = "first" | "second" | "overdue";
const STEPS: Step[] = ["first", "second", "overdue"];
const STEP_CHANNELS: Record<Step, Channel[]> = { first: ["sms", "email"], second: ["push", "email"], overdue: ["sms"] };

/** "2 pozycje", "5 pozycji", "22 pozycje". */
export function itemsWord(n: number) {
  const last = n % 10;
  const lastTwo = n % 100;
  return last >= 2 && last <= 4 && (lastTwo < 12 || lastTwo > 14) ? "pozycje" : "pozycji";
}

type ReminderSettings = Settings<"reminders">;

// ------------------------------------------------------------ projection

export type Projection = { kmPerDay: number; measured: boolean; latestKm: number | null; latestDay: string | null };

/** Average km/day over the last 12 months (2+ readings), else the default yearly mileage (spec §5). */
export function projectionFrom(readings: { valueKm: number; readAt: Date }[], today: string, defaultKmPerYear: number): Projection {
  const sorted = [...readings].sort((a, b) => b.readAt.getTime() - a.readAt.getTime());
  const fallback = defaultKmPerYear / 365;
  if (sorted.length === 0) return { kmPerDay: fallback, measured: false, latestKm: null, latestDay: null };
  const latest = sorted[0];
  const yearAgo = addDaysToDay(today, -365);
  const recent = sorted.filter((r) => warsawDay(r.readAt) >= yearAgo);
  const pair = recent.length >= 2 ? [recent[recent.length - 1], recent[0]] : sorted.length >= 2 ? [sorted[1], sorted[0]] : null;
  let kmPerDay = fallback;
  let measured = false;
  if (pair) {
    const days = (pair[1].readAt.getTime() - pair[0].readAt.getTime()) / 86_400_000;
    const km = pair[1].valueKm - pair[0].valueKm;
    if (days >= 7 && km >= 0) {
      kmPerDay = km / days;
      measured = true;
    }
  }
  return { kmPerDay, measured, latestKm: latest.valueKm, latestDay: warsawDay(latest.readAt) };
}

/** Further ahead than this the mileage says nothing (a car that barely moves): the date alone counts. */
export const MAX_PROJECTION_DAYS = 3650;

/** The day the car is projected to reach `km`, or null when it can't be projected. */
export function projectDay(km: number | null, p: Projection): string | null {
  if (km == null || p.latestKm == null || p.latestDay == null) return null;
  if (p.latestKm >= km) return p.latestDay;
  if (!(p.kmPerDay > 0)) return null;
  const days = Math.ceil((km - p.latestKm) / p.kmPerDay);
  return Number.isFinite(days) && days <= MAX_PROJECTION_DAYS ? addDaysToDay(p.latestDay, days) : null;
}

export type Timeline = { due: string; projected: string | null; byMileage: boolean; first: string; second: string; overdue: string };

/** Due = the earlier of the date and the projected mileage date; the notice days around it. */
export function timelineFor(r: { dueDate: string | null; dueKm: number | null }, p: Projection, s: ReminderSettings): Timeline | null {
  const projected = projectDay(r.dueKm, p);
  const candidates = [r.dueDate, projected].filter((d): d is string => !!d).sort();
  if (candidates.length === 0) return null;
  const due = candidates[0];
  const byMileage = projected != null && (r.dueDate == null || projected < r.dueDate);
  let first = addDaysToDay(due, -s.firstNoticeDays);
  const kmFirst = r.dueKm != null ? projectDay(r.dueKm - s.firstNoticeKm, p) : null;
  if (kmFirst && kmFirst < first) first = kmFirst;
  return { due, projected, byMileage, first, second: addDaysToDay(due, -s.secondNoticeDays), overdue: addDaysToDay(due, s.overdueDays) };
}

export function stateFor(t: Timeline, today: string): OpenState {
  if (today >= t.overdue) return "overdue";
  if (today >= t.due) return "due";
  if (today >= t.first) return "due_soon";
  return "upcoming";
}

/** The latest notice step whose day has come. */
export function stepFor(t: Timeline, today: string): Step | null {
  if (today >= t.overdue) return "overdue";
  if (today >= t.second && t.second > t.first) return "second";
  if (today >= t.first) return "first";
  return null;
}

// ---------------------------------------------------------------- engine

/** `errors`: cars the daily run could not process (logged, the run goes on); `released`: stale bookings opened again. */
export type RunStats = { vehicles: number; sent: number; skipped: number; callList: number; deferred: number; states: number; errors: number; released: number };

const emptyStats = (): RunStats => ({ vehicles: 0, sent: 0, skipped: 0, callList: 0, deferred: 0, states: 0, errors: 0, released: 0 });

async function lastReminderMessageAt(tx: Tx, customerId: string): Promise<Date | null> {
  const [row] = await tx
    .select({ at: sql<Date | null>`max(coalesce(${outboundMessages.sendAfter}, ${outboundMessages.createdAt}))` })
    .from(outboundMessages)
    .where(and(eq(outboundMessages.userId, customerId), like(outboundMessages.templateKey, "reminder\\_%"), ne(outboundMessages.status, "cancelled")));
  return row?.at ? new Date(row.at) : null;
}

const fmtDay = (day: string) => day.split("-").reverse().join(".");

/** Run the engine for one car (spec §5 step 1: also whenever its items, mileage or dates change). */
export async function runRemindersForVehicle(vehicleId: string): Promise<RunStats> {
  const stats = emptyStats();
  const [s, quiet, caps] = await Promise.all([getSettings("reminders"), getSettings("quietHours"), getSettings("caps")]);
  await db.transaction(async (tx) => {
    // One run per car at a time.
    const [vehicle] = await tx.select().from(vehicles).where(eq(vehicles.id, vehicleId)).for("update").limit(1);
    if (!vehicle) return;
    const ownerId = vehicle.currentOwnerId;
    stats.vehicles = 1;
    const at = now();
    const today = warsawDay(at);
    const readings = await tx
      .select({ valueKm: mileageReadings.valueKm, readAt: mileageReadings.readAt })
      .from(mileageReadings)
      .where(eq(mileageReadings.vehicleId, vehicleId))
      .orderBy(desc(mileageReadings.readAt))
      .limit(50);
    const p = projectionFrom(readings, today, s.defaultKmPerYear);
    const kmPerDay = p.measured ? Math.round(p.kmPerDay * 100) / 100 : null;
    if (vehicle.kmPerDay !== kmPerDay) await tx.update(vehicles).set({ kmPerDay }).where(eq(vehicles.id, vehicleId));

    const rows = await tx
      .select({ reminder: reminders, action: serviceActions })
      .from(reminders)
      .leftJoin(serviceActions, eq(serviceActions.id, reminders.serviceActionId))
      .where(and(eq(reminders.vehicleId, vehicleId), inArray(reminders.state, [...OPEN_STATES])));
    if (rows.length === 0) return;

    // Only the current cycle's decisions count: a new due date starts the notices afresh.
    const cycleOf = new Map(rows.map((r) => [r.reminder.id, r.reminder.cycle]));
    const notes = (await tx.select().from(reminderNotifications).where(inArray(reminderNotifications.reminderId, [...cycleOf.keys()]))).filter(
      (n) => n.cycle === cycleOf.get(n.reminderId),
    );
    const noted = (id: string, step: string) => notes.find((n) => n.reminderId === id && n.step === step);
    const record = async (reminderId: string, step: Step | "vip_call", decision: "sent" | "skipped" | "call_list", extra: Partial<typeof reminderNotifications.$inferInsert> = {}) => {
      const cycle = cycleOf.get(reminderId) ?? 1;
      // The VIP wait counts working days from this time: the app clock, not the database's.
      await tx.insert(reminderNotifications).values({ reminderId, cycle, step, decision, createdAt: at, ...extra }).onConflictDoNothing();
      notes.push({ reminderId, cycle, step, decision, createdAt: at } as (typeof notes)[number]);
      if (decision === "skipped") stats.skipped++;
      if (decision === "call_list") stats.callList++;
    };

    type Due = { r: typeof reminders.$inferSelect; action: typeof serviceActions.$inferSelect | null; t: Timeline; step: Step };
    const due: Due[] = [];
    const open: { r: typeof reminders.$inferSelect; action: typeof serviceActions.$inferSelect | null; t: Timeline }[] = [];

    for (const { reminder: r, action } of rows) {
      const t = timelineFor(r, p, s);
      if (!t) continue;
      // Seasonal actions repeat yearly until dismissed: once the season of this reminder is over, start the next one.
      if (action?.seasonStart && action.seasonEnd && today > `${t.due.slice(0, 4)}-${action.seasonEnd}` && today > t.overdue) {
        await tx.update(reminders).set({ state: "dismissed", closedReason: "season_passed" }).where(eq(reminders.id, r.id));
        await tx.insert(reminders).values({
          vehicleId,
          sourceType: "seasonal",
          sourceId: crypto.randomUUID(),
          serviceActionId: action.id,
          title: r.title,
          dueDate: nextSeasonStart(today, action.seasonStart),
          // Work done from now on covers it (src/server/reminders/lifecycle.ts): the app clock, not the database's.
          createdAt: at,
        });
        stats.states++;
        continue;
      }
      const state = stateFor(t, today);
      if (state !== r.state || t.projected !== r.projectedDueDate) {
        await tx.update(reminders).set({ state, projectedDueDate: t.projected }).where(eq(reminders.id, r.id));
        stats.states++;
      }
      const current = { ...r, state, projectedDueDate: t.projected };
      open.push({ r: current, action, t });
      // A car without an owner: states and projection move on, but no notice is decided (nothing is
      // "used up"), so after it's attached the new owner gets the current step, subject to their consent.
      if (!ownerId) continue;
      if ((r.snoozedUntil && today < r.snoozedUntil) || r.customerReportedDoneAt) continue;
      const step = stepFor(t, today);
      if (!step || noted(r.id, step)) continue;
      // A later step makes the unsent earlier ones moot.
      for (const earlier of STEPS.slice(0, STEPS.indexOf(step))) {
        if (!noted(r.id, earlier)) await record(r.id, earlier, "skipped", { reason: "superseded" });
      }
      due.push({ r: current, action, t, step });
    }
    if (due.length === 0 || !ownerId) return;

    const [owner] = await tx
      .select({ user: users, profile: customerProfiles })
      .from(users)
      .innerJoin(customerProfiles, eq(customerProfiles.userId, users.id))
      .where(eq(users.id, ownerId))
      .limit(1);
    if (!owner || owner.user.status === "deactivated") {
      for (const d of due) await record(d.r.id, d.step, "skipped", { reason: "no_customer" });
      return;
    }
    // Without consent the reminder stays in the app and on the staff call list only.
    if (!(await hasConsent(owner.user.id, "service_reminders", tx))) {
      for (const d of due) await record(d.r.id, d.step, "skipped", { reason: "no_consent" });
      return;
    }

    // VIP personal touch: the first notice goes to the call list first (spec §5).
    const sendable: Due[] = [];
    for (const d of due) {
      if (!owner.profile.vip || d.step !== "first") {
        sendable.push(d);
        continue;
      }
      const vip = noted(d.r.id, "vip_call");
      if (!vip) {
        await record(d.r.id, "vip_call", "call_list", { reason: "vip" });
        await tx.update(reminders).set({ assignedTo: owner.profile.contactPersonId }).where(eq(reminders.id, d.r.id));
        continue;
      }
      const since = vip.createdAt ?? at;
      const outcomes = await tx
        .select({ outcome: contactLogs.outcome })
        .from(contactLogs)
        .where(and(eq(contactLogs.reminderId, d.r.id), sql`${contactLogs.at} >= ${since}`));
      const handled = outcomes.find((o) => o.outcome !== "no_answer");
      if (handled) {
        await record(d.r.id, "first", "skipped", { reason: `handled_by_staff:${handled.outcome}` });
        continue;
      }
      const noAnswer = outcomes.some((o) => o.outcome === "no_answer");
      if (noAnswer || workingDaysBetween(warsawDay(since), today) >= s.vipCallWorkingDays) sendable.push(d);
    }
    if (sendable.length === 0) return;

    const [{ n: subs }] = await tx.select({ n: count() }).from(pushSubscriptions).where(eq(pushSubscriptions.userId, owner.user.id));
    // A channel without a real provider on a live install reaches nobody: with none left, the customer is on the call list.
    const reachable: Record<Channel, boolean> = {
      sms: !!owner.user.phone && channelLive("sms"),
      email: !!owner.user.email && channelLive("email"),
      push: subs > 0 && channelLive("push"),
    };
    const allowed = (c: Channel) => reachable[c] && channelAllowed(owner.profile.notificationPrefs, "reminders", c);

    // One message per step for this car; everything else falling due within the bundle window rides along with the first notice.
    for (const step of STEPS) {
      const group = sendable.filter((d) => d.step === step).sort((a, b) => a.t.due.localeCompare(b.t.due));
      if (group.length === 0) continue;
      const primary = group[0];
      const bundled = new Set(group.map((d) => d.r.id));
      const items = [...group];
      if (step === "first") {
        for (const o of open) {
          if (bundled.has(o.r.id) || noted(o.r.id, "first") || o.r.customerReportedDoneAt) continue;
          if (o.r.snoozedUntil && today < o.r.snoozedUntil) continue;
          if (o.t.due <= addDaysToDay(primary.t.due, s.bundleWindowDays)) {
            items.push({ ...o, step: "first" });
            bundled.add(o.r.id);
          }
        }
      }

      let channels = STEP_CHANNELS[step].filter(allowed);
      if (channels.length === 0) channels = (["sms", "email", "push"] as Channel[]).filter(allowed).slice(0, 1);
      if (channels.length === 0) {
        for (const d of items) await record(d.r.id, step, "skipped", { reason: "no_channel" });
        continue;
      }

      // Cap: one reminder message per customer per N days, across cars; then quiet hours.
      const last = await lastReminderMessageAt(tx, owner.user.id);
      const capAt = last ? new Date(last.getTime() + caps.reminderMinDaysPerCustomer * 86_400_000) : null;
      const earliest = capAt && capAt > at ? capAt : at;
      const sendAfter = nextAllowedSendTime(earliest, quiet);
      const reason = capAt && capAt > at ? "cap" : sendAfter > at ? "quiet_hours" : null;
      if (reason) stats.deferred++;

      const key =
        step === "overdue"
          ? "reminder_overdue"
          : primary.r.sourceType === "inspection"
            ? "reminder_inspection"
            : primary.action?.reminderTemplateKey && primary.action.reminderTemplateKey !== "reminder_by_date"
              ? primary.action.reminderTemplateKey
              : primary.t.byMileage
                ? "reminder_by_mileage"
                : "reminder_by_date";
      const path = `/garaz/${vehicleId}`;
      const { url: link } = await createShortLink(tx, { customerId: owner.user.id, target: path, scope: { type: "vehicle", vehicleId } });
      const titles = items.map((d) => d.r.title);
      const vars = {
        imię: owner.user.firstName,
        pojazd: vehicleLabel(vehicle),
        pozycje: titles.length > 1 ? `${titles.length} ${itemsWord(titles.length)} do sprawdzenia: ${titles.join(", ")}` : titles[0],
        data: fmtDay(primary.r.dueDate && !primary.t.byMileage ? primary.r.dueDate : primary.t.due),
        przebieg: primary.r.dueKm != null ? primary.r.dueKm.toLocaleString("pl-PL") : "",
      };
      const ids: string[] = [];
      for (const channel of channels) {
        const to = channel === "sms" ? owner.user.phone! : channel === "email" ? owner.user.email! : "push";
        // null: the admin switched this template off (Szablony); the first message that does go out is the inbox copy.
        const id = await queueMessage(
          { userId: owner.user.id, channel, to, templateKey: key, vars: { ...vars, link: channel === "push" ? "" : link }, inInbox: ids.length === 0, sendAfter, url: path },
          tx,
        );
        if (id) ids.push(id);
      }
      if (ids.length === 0) {
        for (const d of items) await record(d.r.id, step, "skipped", { reason: "template_off" });
        continue;
      }
      for (const d of items) {
        await record(d.r.id, step, "sent", {
          reason,
          outboundMessageIds: ids,
          sendAfter,
          bundledWith: d.r.id === primary.r.id ? null : primary.r.id,
        });
      }
      stats.sent++;
    }
  });
  return stats;
}

const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));

/**
 * The daily run (spec §5: 08:00 Europe/Warsaw) over every car with an open
 * reminder. One car that fails is logged and counted; the others still get
 * their reminders (and the jobs after this one still run).
 */
export async function runDailyReminders(): Promise<RunStats> {
  const [run] = await db.insert(jobRuns).values({ name: "reminders.daily", startedAt: now() }).returning();
  const total = emptyStats();
  const failures: string[] = [];
  try {
    // Bookings the car never came for open again first, so this run picks them up.
    total.released = (await releaseStaleBookings(now())).length;
    const cars = await db
      .selectDistinct({ id: reminders.vehicleId })
      .from(reminders)
      .innerJoin(vehicles, eq(vehicles.id, reminders.vehicleId))
      // Cars without an owner wait until they are attached to a customer.
      .where(and(inArray(reminders.state, [...OPEN_STATES]), eq(vehicles.status, "active"), isNotNull(vehicles.currentOwnerId)));
    for (const c of cars) {
      try {
        const r = await runRemindersForVehicle(c.id);
        for (const k of Object.keys(total) as (keyof RunStats)[]) total[k] += r[k];
      } catch (err) {
        total.errors++;
        failures.push(`${c.id}: ${errorText(err)}`);
        console.error(`[reminders.daily] car ${c.id} failed:`, err);
      }
    }
    const error = failures.length ? `${failures.length} car(s) failed — ${failures.slice(0, 5).join("; ")}`.slice(0, 2000) : null;
    await db.update(jobRuns).set({ finishedAt: now(), stats: total, error }).where(eq(jobRuns.id, run.id));
  } catch (err) {
    await db.update(jobRuns).set({ finishedAt: now(), stats: total, error: errorText(err) }).where(eq(jobRuns.id, run.id));
    throw err;
  }
  return total;
}
