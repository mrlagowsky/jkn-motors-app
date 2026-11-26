import { and, countDistinct, eq, gte, inArray, isNull, like, lt, ne, or, sql } from "drizzle-orm";
import { addDaysToDay, addMonthsToDay, nextAllowedSendTime, warsawDay, warsawTime } from "@/lib/calendar";
import { vehicleLabel } from "@/lib/vehicle";
import { now } from "../clock";
import { db } from "../db/client";
import { outboundMessages, vehicles } from "../db/schema";
import type { JobStats } from "../jobs/runs";
import { MILEAGE_REQUEST_TEMPLATE, type Channel } from "../notify/prefs";
import { notifyCustomer } from "../notify/service";
import { getSettings } from "../settings/service";
import { ACTIVE_VISIT_STATUSES } from "../vehicles/service";

/**
 * The periodic "jaki masz przebieg?" question (owner feedback 26.11.2026, F8).
 * Off until an admin switches it on (Ustawienia → Pytanie o przebieg); runs
 * daily with the reminder run. A car is asked when:
 * - it is active, has an owner (a customer whose account isn't deactivated)
 *   with the service_reminders consent — the question only serves reminders;
 * - its last reading (or, without one, the day it was added) and the last
 *   question are both older than `everyMonths`;
 * - it isn't in the workshop, has no booking in the next 14 days (mileage is
 *   read at check-in) and no reminder that is due (those messages already ask
 *   for the mileage).
 * One message per customer covers all their cars, oldest reading first, at
 * most `maxPerDay` customers a day, not within the reminder cap of a reminder
 * or another question, and never in quiet hours. Each customer's cars are
 * claimed (vehicles.mileage_requested_at) in the transaction that queues the
 * message, so a retry or a second run never asks twice; when no channel can
 * carry it, the claim rolls back. Eligibility depends on dates only, so a day
 * missed while the worker was down is simply caught up the next run.
 */

/** [PROPOZYCJA] A booking this close means the mileage is read at check-in anyway. */
export const MILEAGE_SKIP_BOOKING_DAYS = 14;

type Candidate = { id: string; ownerId: string; make: string; model: string; nickname: string | null; firstName: string };

class NoChannel extends Error {}

/** "Porsche 911", "Porsche 911 i Mazda MX-5", "A, B i C". */
export function carsPhrase(labels: string[]): string {
  if (labels.length <= 1) return labels[0] ?? "";
  return `${labels.slice(0, -1).join(", ")} i ${labels[labels.length - 1]}`;
}

/** Where the question's link goes for a signed-in customer: the car's mileage card, or the form for several cars. */
export function mileagePath(vehicleIds: string[]): string {
  return vehicleIds.length === 1 ? `/garaz/${vehicleIds[0]}?przebieg=1#przebieg` : "/garaz/przebieg";
}

export async function sendMileageRequests(): Promise<JobStats> {
  const s = await getSettings("mileageRequests");
  if (!s.enabled) return { enabled: 0 };
  const [quiet, caps] = await Promise.all([getSettings("quietHours"), getSettings("caps")]);
  const at = now();
  const today = warsawDay(at);
  const cutoff = warsawTime(addMonthsToDay(today, -s.everyMonths), "00:00");
  const bookingUntil = addDaysToDay(today, MILEAGE_SKIP_BOOKING_DAYS);
  const channels = (Object.keys(s.channels) as Channel[]).filter((c) => s.channels[c]);
  const stats = { enabled: 1, candidates: 0, customers: 0, asked: 0, cars: 0, deferredCap: 0, noChannel: 0, limited: 0 };
  if (channels.length === 0) return stats;

  const lastRead = sql`coalesce((select max(r.read_at) from mileage_readings r where r.vehicle_id = v.id), v.created_at)`;
  const { rows } = await db.execute<{ id: string; owner_id: string; make: string; model: string; nickname: string | null; first_name: string }>(sql`
    select v.id, v.current_owner_id as owner_id, v.make, v.model, v.nickname, u.first_name
    from vehicles v
    join users u on u.id = v.current_owner_id
    where v.status = 'active'
      and u.role = 'customer' and u.status <> 'deactivated'
      and (v.mileage_requested_at is null or v.mileage_requested_at < ${cutoff})
      and ${lastRead} < ${cutoff}
      and not exists (select 1 from visits x where x.vehicle_id = v.id and x.is_backfill = false
        and x.status in (${sql.join(ACTIVE_VISIT_STATUSES.map((st) => sql`${st}`), sql`, `)}))
      and not exists (select 1 from appointments a where a.vehicle_id = v.id and a.status = 'scheduled'
        and a.day >= ${today} and a.day <= ${bookingUntil})
      and coalesce((select c.granted from consents c where c.user_id = u.id and c.type = 'service_reminders'
        order by c.at desc, c.created_at desc limit 1), false)
      and not exists (select 1 from reminders m where m.vehicle_id = v.id and m.state in ('due_soon', 'due', 'overdue'))
    order by ${lastRead} asc, v.created_at asc, v.id asc
  `);
  stats.candidates = rows.length;

  // Per customer, in the order of their oldest car.
  const byOwner = new Map<string, Candidate[]>();
  for (const r of rows) {
    const c: Candidate = { id: r.id, ownerId: r.owner_id, make: r.make, model: r.model, nickname: r.nickname, firstName: r.first_name };
    byOwner.set(c.ownerId, [...(byOwner.get(c.ownerId) ?? []), c]);
  }
  stats.customers = byOwner.size;

  // maxPerDay counts every customer asked today, also by an earlier run (a catch-up, a retry).
  // Questions always carry sendAfter (the run time, or the end of quiet hours).
  const [{ n: askedToday }] = await db
    .select({ n: countDistinct(outboundMessages.userId) })
    .from(outboundMessages)
    .where(
      and(
        eq(outboundMessages.templateKey, MILEAGE_REQUEST_TEMPLATE),
        ne(outboundMessages.status, "cancelled"),
        gte(outboundMessages.sendAfter, warsawTime(today, "00:00")),
      ),
    );
  let budget = Math.max(0, s.maxPerDay - askedToday);
  const sendAfter = nextAllowedSendTime(at, quiet);

  for (const [customerId, cars] of byOwner) {
    if (budget <= 0) {
      stats.limited++;
      continue;
    }
    // The reminder cap: no question right after a reminder or another question.
    if (await withinCap(customerId, at, caps.reminderMinDaysPerCustomer)) {
      stats.deferredCap++;
      continue;
    }
    try {
      const claimed = await db.transaction(async (tx) => {
        const ids = await tx
          .update(vehicles)
          .set({ mileageRequestedAt: at })
          .where(
            and(
              inArray(vehicles.id, cars.map((c) => c.id)),
              eq(vehicles.currentOwnerId, customerId),
              eq(vehicles.status, "active"),
              or(isNull(vehicles.mileageRequestedAt), lt(vehicles.mileageRequestedAt, cutoff)),
            ),
          )
          .returning({ id: vehicles.id });
        if (ids.length === 0) return 0;
        const asked = cars.filter((c) => ids.some((x) => x.id === c.id));
        const vehicleIds = asked.map((c) => c.id);
        const sent = await notifyCustomer(tx, {
          customerId,
          templateKey: MILEAGE_REQUEST_TEMPLATE,
          vars: { imię: asked[0].firstName, pojazd: carsPhrase(asked.map(vehicleLabel)) },
          path: mileagePath(vehicleIds),
          scope: { type: "mileage", vehicleIds },
          choice: "push_email",
          prefType: "mileage",
          channels,
          sendAfter,
        });
        // Nobody to tell (channels off, no device or address, templates off): the cars stay unasked.
        if (sent.length === 0) throw new NoChannel();
        return asked.length;
      });
      if (claimed > 0) {
        stats.asked++;
        stats.cars += claimed;
        budget--;
      }
    } catch (err) {
      if (!(err instanceof NoChannel)) throw err;
      stats.noChannel++;
    }
  }
  return stats;
}

/** A reminder or a mileage question for this customer within the last `days` (or still waiting to go out). */
async function withinCap(customerId: string, at: Date, days: number): Promise<boolean> {
  if (days <= 0) return false;
  const [row] = await db
    .select({ last: sql<Date | null>`max(coalesce(${outboundMessages.sendAfter}, ${outboundMessages.createdAt}))` })
    .from(outboundMessages)
    .where(
      and(
        eq(outboundMessages.userId, customerId),
        or(like(outboundMessages.templateKey, "reminder\\_%"), eq(outboundMessages.templateKey, MILEAGE_REQUEST_TEMPLATE)),
        ne(outboundMessages.status, "cancelled"),
      ),
    );
  const last = row?.last ? new Date(row.last) : null;
  return !!last && last.getTime() + days * 86_400_000 > at.getTime();
}
