import { and, eq, inArray, isNotNull, or, sql } from "drizzle-orm";
import { warsawDay } from "@/lib/calendar";
import { now } from "../clock";
import { db, type DbOrTx, type Tx } from "../db/client";
import { appointments, contactLogs, customerRequests, recommendations, reminders, serviceItems, vehicles, visits } from "../db/schema";
import { scheduleReminderRun } from "./schedule";
import {
  SOURCE_REMOVED,
  SOURCE_RESOLVED,
  supersededBy,
  syncSourceReminder,
  writeSourceReminder,
  type Reminder,
  type ReminderSource,
  type ReminderWant,
} from "./service";

/**
 * How reminders follow the service record (spec §5):
 * - Only agreed work counts: an approved item on a past record, or on a visit
 *   whose scope the customer approved — not proposed work waiting for a
 *   decision, not declined work, not a cancelled visit.
 * - Per service action the item done last (by the day it was performed, then
 *   the visit, then when it was entered) keeps the open reminder; older ones
 *   stay closed as superseded by it, whatever order they were typed in. A
 *   seasonal reminder that started before that work is covered by it.
 * - When the newest work goes away (deleted, declined, cancelled), what it
 *   superseded opens again.
 * - A recommendation an item resolves is "scheduled" while the item is
 *   proposed and "done" once it is agreed; it opens again if the item goes.
 * - Booked reminders are done when the visit that covered them is handed
 *   over; a phone booking or a confirmed date the car never came for opens
 *   again after a while.
 */

type Fact = {
  item: typeof serviceItems.$inferSelect;
  visit: { status: (typeof visits.$inferSelect)["status"]; isBackfill: boolean; scopeApproved: boolean; checkedInAt: Date };
};

/** Agreed work that stands. */
const agreed = (f: Fact) => f.item.approvalStatus === "approved" && f.visit.status !== "cancelled" && (f.visit.isBackfill || f.visit.scopeApproved);
/** Proposed or waiting for the customer's decision. */
const proposed = (f: Fact) => f.item.approvalStatus !== "declined" && f.visit.status !== "cancelled" && !agreed(f);

const dayOf = (f: Fact) => warsawDay(f.item.performedAt ?? f.item.createdAt);
/** Newest first: the day the work was done, then the visit, then when it was entered. */
const newerFirst = (a: Fact, b: Fact) =>
  dayOf(b).localeCompare(dayOf(a)) ||
  b.visit.checkedInAt.getTime() - a.visit.checkedInAt.getTime() ||
  b.item.createdAt.getTime() - a.item.createdAt.getTime() ||
  b.item.id.localeCompare(a.item.id);

const sourceOf = (r: Reminder): ReminderSource => ({
  vehicleId: r.vehicleId,
  sourceType: r.sourceType as ReminderSource["sourceType"],
  sourceId: r.sourceId!,
  title: r.title,
  dueDate: r.dueDate,
  dueKm: r.dueKm,
  serviceActionId: r.serviceActionId,
});

const REMOVED: ReminderWant = { open: false, state: "dismissed", reason: SOURCE_REMOVED };

/**
 * Bring the item and seasonal reminders of one car — and the recommendations
 * its items resolve — in line with its record. Idempotent: call it in the
 * transaction of any change to the car's items or visits.
 */
export async function syncItemReminders(tx: Tx, vehicleId: string, actorId: string | null) {
  // One sync (or engine run) per car at a time.
  await tx.select({ id: vehicles.id }).from(vehicles).where(eq(vehicles.id, vehicleId)).for("update");
  const facts: Fact[] = await tx
    .select({
      item: serviceItems,
      visit: {
        status: visits.status,
        isBackfill: visits.isBackfill,
        scopeApproved: sql<boolean>`${visits.scopeApproval} is not null`,
        checkedInAt: visits.checkedInAt,
      },
    })
    .from(serviceItems)
    .innerJoin(visits, eq(visits.id, serviceItems.visitId))
    .where(eq(serviceItems.vehicleId, vehicleId));
  const rows = await tx
    .select()
    .from(reminders)
    .where(and(eq(reminders.vehicleId, vehicleId), inArray(reminders.sourceType, ["item", "seasonal"])))
    .for("update");

  const latest = new Map<string, Fact>();
  for (const f of facts.filter(agreed).sort(newerFirst)) {
    const action = f.item.serviceActionId;
    if (action && !latest.has(action)) latest.set(action, f);
  }
  // The day the engine last rolled a passed season over into a seasonal reminder, per action.
  const seasonFrom = new Map<string, string>();
  for (const r of rows) {
    if (r.sourceType !== "seasonal" || !r.serviceActionId) continue;
    const day = warsawDay(r.createdAt);
    if ((seasonFrom.get(r.serviceActionId) ?? "") < day) seasonFrom.set(r.serviceActionId, day);
  }

  let changed = false;
  const byItem = new Map(rows.filter((r) => r.sourceType === "item" && r.sourceId).map((r) => [r.sourceId!, r]));
  for (const f of facts) {
    const action = f.item.serviceActionId;
    const newest = action ? latest.get(action) : undefined;
    const want: ReminderWant = !agreed(f)
      ? REMOVED
      : newest && newest.item.id !== f.item.id
        ? { open: false, state: "done", reason: supersededBy(newest.item.id) }
        : action && (seasonFrom.get(action) ?? "") > dayOf(f)
          ? // Its season already passed and the next one has its own reminder (a paper card typed in late).
            { open: false, state: "dismissed", reason: "season_passed" }
          : { open: true };
    const source: ReminderSource = {
      vehicleId,
      sourceType: "item",
      sourceId: f.item.id,
      title: f.item.name,
      dueDate: f.item.nextDueDate,
      dueKm: f.item.nextDueKm,
      serviceActionId: f.item.serviceActionId,
    };
    // An older item without a reminder needs none.
    if (await writeSourceReminder(tx, byItem.get(f.item.id) ?? null, source, want, actorId)) changed = true;
  }

  const itemIds = new Set(facts.map((f) => f.item.id));
  for (const r of rows) {
    if (!r.sourceId) continue;
    if (r.sourceType === "item" && !itemIds.has(r.sourceId)) {
      // The item was deleted.
      if (await writeSourceReminder(tx, r, sourceOf(r), REMOVED, actorId)) changed = true;
    } else if (r.sourceType === "seasonal" && r.serviceActionId) {
      const newest = latest.get(r.serviceActionId);
      const covered = newest && dayOf(newest) >= warsawDay(r.createdAt);
      const want: ReminderWant = covered ? { open: false, state: "done", reason: supersededBy(newest.item.id) } : { open: true };
      if (await writeSourceReminder(tx, r, sourceOf(r), want, actorId)) changed = true;
    }
  }

  if (await syncResolvedRecommendations(tx, vehicleId, facts, actorId)) changed = true;
  if (changed) await scheduleReminderRun(tx, vehicleId);
}

/**
 * The item that keeps the open reminder for this service action on this car
 * (the newest agreed work, by the same rules as syncItemReminders), with the
 * check-in mileage of its visit; null when there is none.
 */
export async function latestAgreedItem(conn: DbOrTx, vehicleId: string, serviceActionId: string) {
  const facts = await conn
    .select({
      item: serviceItems,
      visit: {
        status: visits.status,
        isBackfill: visits.isBackfill,
        scopeApproved: sql<boolean>`${visits.scopeApproval} is not null`,
        checkedInAt: visits.checkedInAt,
        mileageInKm: visits.mileageInKm,
      },
    })
    .from(serviceItems)
    .innerJoin(visits, eq(visits.id, serviceItems.visitId))
    .where(and(eq(serviceItems.vehicleId, vehicleId), eq(serviceItems.serviceActionId, serviceActionId)));
  const newest = facts.filter(agreed).sort(newerFirst)[0];
  return newest ? { item: newest.item, mileageInKm: newest.visit.mileageInKm, performedDay: dayOf(newest) } : null;
}

/** A recommendation's reminder follows its status: open or scheduled → open; done → resolved; declined → closed. */
export async function syncRecommendationReminder(conn: DbOrTx, rec: typeof recommendations.$inferSelect, actorId: string | null) {
  const want: ReminderWant =
    rec.status === "open" || rec.status === "scheduled"
      ? { open: true }
      : rec.status === "done"
        ? { open: false, state: "done", reason: SOURCE_RESOLVED }
        : REMOVED;
  return syncSourceReminder(
    conn,
    { vehicleId: rec.vehicleId, sourceType: "recommendation", sourceId: rec.id, title: rec.title, dueDate: rec.dueDate, dueKm: rec.dueKm },
    want,
    actorId,
  );
}

/**
 * Recommendations the car's items resolve: "scheduled" while the item is
 * proposed, "done" once it is agreed, open again when it is gone. A status
 * staff set by hand (declined, done without an item) is left alone.
 */
async function syncResolvedRecommendations(tx: Tx, vehicleId: string, facts: Fact[], actorId: string | null) {
  const linked = [...new Set(facts.map((f) => f.item.resolvesRecommendationId).filter((id): id is string => !!id))];
  const recs = await tx
    .select()
    .from(recommendations)
    .where(
      and(
        eq(recommendations.vehicleId, vehicleId),
        or(linked.length ? inArray(recommendations.id, linked) : undefined, isNotNull(recommendations.resolvedByItemId)),
      ),
    );
  let changed = false;
  for (const rec of recs) {
    const linking = facts.filter((f) => f.item.resolvesRecommendationId === rec.id);
    const done = linking.filter(agreed).sort(newerFirst)[0];
    const planned = linking.filter(proposed).sort(newerFirst)[0];
    const byItem = !!rec.resolvedByItemId;
    let next: { status: typeof rec.status; resolvedByItemId: string | null } | null = null;
    if (done) next = { status: "done", resolvedByItemId: done.item.id };
    else if (planned && (rec.status === "open" || rec.status === "scheduled" || (rec.status === "done" && byItem))) {
      next = { status: "scheduled", resolvedByItemId: planned.item.id };
    } else if (!planned && byItem && (rec.status === "done" || rec.status === "scheduled")) {
      next = { status: "open", resolvedByItemId: null };
    }
    if (!next || (next.status === rec.status && next.resolvedByItemId === rec.resolvedByItemId)) continue;
    const [updated] = await tx.update(recommendations).set(next).where(eq(recommendations.id, rec.id)).returning();
    await syncRecommendationReminder(tx, updated, actorId);
    changed = true;
  }
  return changed;
}

/**
 * A visit's scope was approved, the visit was cancelled or handed over:
 * its items' reminders follow (call in the same transaction, after the
 * change). At handover the reminders booked for the visit are done.
 */
export async function syncVisitReminders(tx: Tx, visitId: string, actorId: string | null) {
  const [visit] = await tx
    .select({ id: visits.id, vehicleId: visits.vehicleId, status: visits.status, isBackfill: visits.isBackfill, checkedInAt: visits.checkedInAt })
    .from(visits)
    .where(eq(visits.id, visitId))
    .limit(1);
  if (!visit) return;
  await syncItemReminders(tx, visit.vehicleId, actorId);
  if (visit.status === "delivered" && !visit.isBackfill && (await closeBookedByVisit(tx, visit))) {
    await scheduleReminderRun(tx, visit.vehicleId);
  }
}

/**
 * Reminders booked for this visit — by the booking the car came on, the
 * request that booking was made from, a date confirmed on a request (booking
 * off) or a call before the car came — are done once it is handed over.
 */
async function closeBookedByVisit(tx: Tx, visit: { id: string; vehicleId: string; checkedInAt: Date }) {
  const rows = await tx
    .update(reminders)
    .set({ state: "done", closedReason: `visit:${visit.id}`, updatedAt: now() })
    .where(
      and(
        eq(reminders.vehicleId, visit.vehicleId),
        eq(reminders.state, "booked"),
        sql`(
          exists (select 1 from ${appointments} a where a.visit_id = ${visit.id}
            and (${reminders.closedReason} = 'appointment:' || a.id::text or ${reminders.closedReason} = 'request:' || a.request_id::text))
          or exists (select 1 from ${customerRequests} q where ${reminders.closedReason} = 'request:' || q.id::text
            and q.closed_at <= ${visit.checkedInAt} and not exists (select 1 from ${appointments} a2 where a2.request_id = q.id))
          or (${reminders.closedReason} = 'contact:booked' and exists (select 1 from ${contactLogs} c
            where c.reminder_id = ${reminders.id} and c.outcome = 'booked' and c.at <= ${visit.checkedInAt}))
        )`,
      ),
    )
    .returning({ id: reminders.id });
  return rows.length > 0;
}

/** [PROPOZYCJA] A phone booking ("Umówiony" on the call list) the car never came for opens again after this many days. */
export const PHONE_BOOKING_DAYS = 30;
/** [PROPOZYCJA] A date confirmed on a request (online booking off) that passed this many days ago without the car. */
export const MISSED_REQUEST_DAYS = 3;

/**
 * Daily: reminders booked by phone, or for a date confirmed on a request,
 * whose car never came open again, so messages and the call list pick them up
 * (a booking made online opens again through its own no-show or cancel).
 * Returns the cars whose reminders opened.
 */
export async function releaseStaleBookings(at: Date, conn: DbOrTx = db): Promise<string[]> {
  const phoneCutoff = new Date(at.getTime() - PHONE_BOOKING_DAYS * 86_400_000);
  const requestCutoff = new Date(at.getTime() - MISSED_REQUEST_DAYS * 86_400_000);
  const cameSince = (since: ReturnType<typeof sql>) =>
    sql`exists (select 1 from ${visits} v where v.vehicle_id = ${reminders.vehicleId} and v.status <> 'cancelled' and v.is_backfill = false and v.checked_in_at >= ${since})`;
  const lastCall = sql`(select max(c.at) from ${contactLogs} c where c.reminder_id = ${reminders.id} and c.outcome = 'booked')`;
  const rows = await conn
    .update(reminders)
    .set({ state: "upcoming", closedReason: null, updatedAt: at })
    .where(
      and(
        eq(reminders.state, "booked"),
        sql`(
          (${reminders.closedReason} = 'contact:booked' and coalesce(${lastCall}, ${reminders.updatedAt}) < ${phoneCutoff}
            and not ${cameSince(sql`coalesce(${lastCall}, ${reminders.updatedAt})`)})
          or exists (select 1 from ${customerRequests} q where ${reminders.closedReason} = 'request:' || q.id::text
            and q.appointment_at < ${requestCutoff}
            and not exists (select 1 from ${appointments} a where a.request_id = q.id)
            and not ${cameSince(sql`coalesce(q.closed_at, q.appointment_at)`)})
        )`,
      ),
    )
    .returning({ vehicleId: reminders.vehicleId });
  return [...new Set(rows.map((r) => r.vehicleId))];
}
