import { sql } from "drizzle-orm";
import { addDaysToDay, warsawDay } from "@/lib/calendar";
import { assertAdmin, type Actor } from "../authz/actor";
import { now } from "../clock";
import { db } from "../db/client";

/**
 * Raporty, basic (spec §10): from service records, not accounting — visits
 * and revenue per month and category, reminders due in 30 days, reminder →
 * request → visit conversion, campaign results, SMS spend, activation rate,
 * top customers by 12-month spend as VIP candidates.
 */

type Row = Record<string, unknown>;
const rows = async <T extends Row>(q: ReturnType<typeof sql>) => (await db.execute(q)).rows as T[];
const month = (col: ReturnType<typeof sql>) => sql`to_char(date_trunc('month', ${col} at time zone 'Europe/Warsaw'), 'YYYY-MM')`;

export async function reports(actor: Actor) {
  assertAdmin(actor);
  const at = now();
  const since = new Date(at.getTime() - 365 * 86_400_000);
  const today = warsawDay(at);
  const in30 = addDaysToDay(today, 30);

  const [byMonth, byCategory, due, conversion, campaigns, smsSpend, activation, top] = await Promise.all([
    rows<{ month: string; visits: number; gross: number }>(sql`
      select ${month(sql`v.delivered_at`)} as month, count(distinct v.id)::int as visits, coalesce(sum(si.gross_grosze), 0)::bigint as gross
      from visits v left join service_items si on si.visit_id = v.id and si.approval_status = 'approved'
      where v.status = 'delivered' and v.is_backfill = false and v.delivered_at >= ${since}
      group by 1 order by 1`),
    rows<{ category: string | null; items: number; gross: number }>(sql`
      select coalesce(c.name, 'Inne') as category, count(si.id)::int as items, coalesce(sum(si.gross_grosze), 0)::bigint as gross
      from service_items si join visits v on v.id = si.visit_id left join service_categories c on c.id = si.category_id
      where v.status = 'delivered' and v.is_backfill = false and v.delivered_at >= ${since} and si.approval_status = 'approved'
      group by 1 order by 3 desc`),
    rows<{ state: string; n: number }>(sql`
      select r.state::text as state, count(*)::int as n from reminders r join vehicles ve on ve.id = r.vehicle_id
      where ve.status = 'active' and r.state in ('upcoming','due_soon','due','overdue') and least(r.due_date, r.projected_due_date) <= ${in30}
      group by 1`),
    rows<{ notified: number; requested: number; visited: number }>(sql`
      with notified as (
        select n.reminder_id, min(n.created_at) as at from reminder_notifications n
        where n.decision = 'sent' and n.created_at >= ${since} group by n.reminder_id
      )
      select count(*)::int as notified,
        count(*) filter (where exists (select 1 from customer_requests q where q.source = 'reminder' and q.source_id = notified.reminder_id))::int as requested,
        count(*) filter (where exists (
          select 1 from reminders r join visits v on v.vehicle_id = r.vehicle_id
          where r.id = notified.reminder_id and v.is_backfill = false and v.checked_in_at >= notified.at and v.checked_in_at < notified.at + interval '90 days'
        ))::int as visited
      from notified`),
    rows<{ id: string; name: string; status: string; recipients: number; delivered: number; requests: number; cost: number | null }>(sql`
      select c.id, c.name, c.status::text as status,
        (select count(distinct cr.customer_id) from campaign_recipients cr where cr.campaign_id = c.id and cr.outbound_message_id is not null)::int as recipients,
        (select count(*) from outbound_messages m where m.campaign_id = c.id and m.status in ('sent','delivered'))::int as delivered,
        (select count(*) from customer_requests q where q.source = 'campaign' and q.source_id = c.id)::int as requests,
        (select sum(m.cost) from outbound_messages m where m.campaign_id = c.id and m.channel = 'sms')::bigint as cost
      from campaigns c where c.status <> 'draft' order by c.last_run_at desc nulls last limit 12`),
    rows<{ month: string; parts: number; cost: number | null }>(sql`
      select ${month(sql`coalesce(m.sent_at, m.created_at)`)} as month, coalesce(sum(m.sms_parts), 0)::int as parts, sum(m.cost)::bigint as cost
      from outbound_messages m where m.channel = 'sms' and m.status in ('sent','delivered') and coalesce(m.sent_at, m.created_at) >= ${since}
      group by 1 order by 1`),
    rows<{ total: number; activated: number; sent: number }>(sql`
      select count(*)::int as total,
        count(*) filter (where p.invite_status = 'activated')::int as activated,
        count(*) filter (where p.invite_status in ('sent','opened','activated','bounced'))::int as sent
      from users u join customer_profiles p on p.user_id = u.id where u.role = 'customer' and u.status <> 'deactivated'`),
    rows<{ id: string; first_name: string; last_name: string; vip: boolean; visits: number; gross: number }>(sql`
      select u.id, u.first_name, u.last_name, p.vip, count(distinct v.id)::int as visits, coalesce(sum(si.gross_grosze), 0)::bigint as gross
      from visits v join users u on u.id = v.customer_id join customer_profiles p on p.user_id = u.id left join service_items si on si.visit_id = v.id and si.approval_status = 'approved'
      where v.status = 'delivered' and v.is_backfill = false and v.delivered_at >= ${since} and u.status <> 'deactivated'
      group by u.id, u.first_name, u.last_name, p.vip order by gross desc limit 10`),
  ]);
  const num = (v: unknown) => (v == null ? null : Number(v));
  return {
    byMonth: byMonth.map((r) => ({ month: r.month, visits: Number(r.visits), gross: Number(r.gross) })),
    byCategory: byCategory.map((r) => ({ category: r.category ?? "Inne", items: Number(r.items), gross: Number(r.gross) })),
    due: Object.fromEntries(due.map((r) => [r.state, Number(r.n)])) as Record<string, number>,
    conversion: { notified: Number(conversion[0]?.notified ?? 0), requested: Number(conversion[0]?.requested ?? 0), visited: Number(conversion[0]?.visited ?? 0) },
    campaigns: campaigns.map((c) => ({ ...c, recipients: Number(c.recipients), delivered: Number(c.delivered), requests: Number(c.requests), cost: num(c.cost) })),
    smsSpend: smsSpend.map((r) => ({ month: r.month, parts: Number(r.parts), cost: num(r.cost) })),
    activation: { total: Number(activation[0]?.total ?? 0), activated: Number(activation[0]?.activated ?? 0), sent: Number(activation[0]?.sent ?? 0) },
    top: top.map((r) => ({ id: r.id, name: `${r.first_name} ${r.last_name}`.trim(), vip: r.vip, visits: Number(r.visits), gross: Number(r.gross) })),
  };
}
