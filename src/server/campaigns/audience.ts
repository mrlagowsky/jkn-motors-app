import { and, asc, count, eq, inArray, ne, notInArray, or, sql, type SQL } from "drizzle-orm";
import { addDaysToDay, warsawDay, warsawTime } from "@/lib/calendar";
import { now } from "../clock";
import { db } from "../db/client";
import { consents, customerProfiles, outboundMessages, pushSubscriptions, users, vehicles, type AudienceFilter, type NotificationPrefs } from "../db/schema";
import { channelAllowed, type Channel } from "../notify/prefs";
import { getSettings } from "../settings/service";

/**
 * Campaign audience (spec §7 step 2): filters combine with AND, values in one
 * filter with OR; manual additions and removals on top. Consent filtering
 * and the marketing frequency cap are automatic and cannot be overridden.
 */

const list = (values: string[]) => sql.join(values.map((v) => sql`${v}`), sql`, `);

function conditions(f: AudienceFilter): SQL[] {
  const c: SQL[] = [];
  if (f.vip === "only") c.push(eq(customerProfiles.vip, true));
  if (f.vip === "exclude") c.push(eq(customerProfiles.vip, false));
  if (f.customerTypes?.length) c.push(inArray(customerProfiles.type, f.customerTypes));
  if (f.account === "activated") c.push(eq(customerProfiles.inviteStatus, "activated"));
  if (f.account === "not_activated") c.push(ne(customerProfiles.inviteStatus, "activated"));

  const v = f.vehicle;
  if (v && (v.makes?.length || v.models?.length || v.yearFrom || v.yearTo || v.origins?.length || v.fuels?.length)) {
    const parts: SQL[] = [sql`v.current_owner_id = ${users.id}`, sql`v.status = 'active'`];
    if (v.makes?.length) parts.push(sql`lower(v.make) in (${list(v.makes.map((m) => m.toLowerCase()))})`);
    if (v.models?.length) parts.push(sql`lower(v.model) in (${list(v.models.map((m) => m.toLowerCase()))})`);
    if (v.yearFrom) parts.push(sql`v.model_year >= ${v.yearFrom}`);
    if (v.yearTo) parts.push(sql`v.model_year <= ${v.yearTo}`);
    if (v.origins?.length) parts.push(sql`v.origin::text in (${list(v.origins)})`);
    if (v.fuels?.length) parts.push(sql`lower(v.fuel) in (${list(v.fuels.map((x) => x.toLowerCase()))})`);
    c.push(sql`exists (select 1 from vehicles v where ${sql.join(parts, sql` and `)})`);
  }

  const h = f.history;
  if (h && (h.categoryIds?.length || h.actionIds?.length)) {
    const what: SQL[] = [];
    if (h.categoryIds?.length) what.push(sql`si.category_id in (${list(h.categoryIds)})`);
    if (h.actionIds?.length) what.push(sql`si.service_action_id::text in (${list(h.actionIds)})`);
    const within = h.withinMonths ? sql` and coalesce(si.performed_at, vi.checked_in_at) >= ${now()}::timestamptz - make_interval(months => ${h.withinMonths}::int)` : sql``;
    const q = sql`exists (select 1 from service_items si join visits vi on vi.id = si.visit_id where vi.customer_id = ${users.id} and vi.status <> 'cancelled' and si.approval_status = 'approved' and (${sql.join(what, sql` or `)})${within})`;
    c.push(h.mode === "never" ? sql`not ${q}` : q);
  }

  const lv = f.lastVisit;
  if (lv?.months) {
    const last = sql`(select max(coalesce(vi.delivered_at, vi.checked_in_at)) from visits vi where vi.customer_id = ${users.id} and vi.status = 'delivered')`;
    const cutoff = sql`${now()}::timestamptz - make_interval(months => ${lv.months}::int)`;
    c.push(lv.mode === "older_than" ? sql`${last} < ${cutoff}` : sql`${last} >= ${cutoff}`);
  }

  const d = f.dueSoon;
  if (d?.withinDays != null) {
    const limit = addDaysToDay(warsawDay(now()), d.withinDays);
    const action = d.actionIds?.length ? sql` and r.service_action_id::text in (${list(d.actionIds)})` : sql``;
    c.push(
      sql`exists (select 1 from reminders r join vehicles v on v.id = r.vehicle_id where v.current_owner_id = ${users.id} and v.status = 'active' and r.state in ('upcoming','due_soon','due','overdue') and least(r.due_date, r.projected_due_date) <= ${limit}${action})`,
    );
  }

  const e = f.event;
  if (e?.eventId) {
    c.push(
      e.mode === "attended"
        ? sql`exists (select 1 from event_rsvps er where er.event_id = ${e.eventId} and er.customer_id = ${users.id} and er.checked_in_at is not null)`
        : sql`exists (select 1 from event_rsvps er where er.event_id = ${e.eventId} and er.customer_id = ${users.id} and er.status in ('yes','waitlist'))`,
    );
  }
  return c;
}

export type AudienceMember = {
  id: string;
  firstName: string;
  lastName: string;
  email: string | null;
  phone: string | null;
  vip: boolean;
  prefs: NotificationPrefs;
};

/** Everyone the filter matches (before consent and caps). */
export async function matchAudience(f: AudienceFilter): Promise<AudienceMember[]> {
  const base = [eq(users.role, "customer"), ne(users.status, "deactivated")];
  const filtered = conditions(f);
  const include = (f.include ?? []).filter((id) => /^[0-9a-f-]{36}$/i.test(id));
  const exclude = (f.exclude ?? []).filter((id) => /^[0-9a-f-]{36}$/i.test(id));
  const match = filtered.length ? and(...filtered)! : sql`true`;
  return db
    .select({
      id: users.id,
      firstName: users.firstName,
      lastName: users.lastName,
      email: users.email,
      phone: users.phone,
      vip: customerProfiles.vip,
      prefs: customerProfiles.notificationPrefs,
    })
    .from(users)
    .innerJoin(customerProfiles, eq(customerProfiles.userId, users.id))
    .where(
      and(
        ...base,
        include.length ? or(match, inArray(users.id, include)) : match,
        exclude.length ? notInArray(users.id, exclude) : undefined,
      ),
    )
    .orderBy(asc(users.lastName), asc(users.firstName));
}

export type Eligibility = {
  member: AudienceMember;
  /** Channels this customer gets, in delivery order. */
  channels: Channel[];
  skippedReason: string | null;
};

const CONSENT_FOR: Record<Channel, "marketing_sms" | "marketing_email" | "marketing_push"> = {
  sms: "marketing_sms",
  email: "marketing_email",
  push: "marketing_push",
};

/**
 * Per customer: the marketing channels allowed by consent, contact details,
 * push subscription and their own preferences; then the cap (none in the
 * last N days, at most M per calendar month). "One channel per customer"
 * takes the first of push → e-mail → SMS to save cost (spec §7 step 3).
 */
export async function eligibility(
  members: AudienceMember[],
  channels: Channel[],
  mode: "one_channel" | "all_channels",
  opts: { excludeCampaignId?: string | null } = {},
): Promise<Eligibility[]> {
  if (members.length === 0) return [];
  const ids = members.map((m) => m.id);
  const caps = await getSettings("caps");
  const [consentRows, subs, recent, month] = await Promise.all([
    db
      .selectDistinctOn([consents.userId, consents.type], { userId: consents.userId, type: consents.type, granted: consents.granted })
      .from(consents)
      .where(inArray(consents.userId, ids))
      .orderBy(consents.userId, consents.type, sql`${consents.at} desc`, sql`${consents.createdAt} desc`),
    db.select({ userId: pushSubscriptions.userId, n: count() }).from(pushSubscriptions).where(inArray(pushSubscriptions.userId, ids)).groupBy(pushSubscriptions.userId),
    marketingSince(ids, new Date(now().getTime() - caps.marketingMinDays * 86_400_000), opts.excludeCampaignId),
    marketingSince(ids, warsawTime(`${warsawDay(now()).slice(0, 7)}-01`), opts.excludeCampaignId),
  ]);
  const granted = new Set(consentRows.filter((r) => r.granted).map((r) => `${r.userId}:${r.type}`));
  const pushers = new Set(subs.filter((s) => s.n > 0).map((s) => s.userId));
  const order: Channel[] = ["push", "email", "sms"];
  return members.map((m) => {
    const reachable: Record<Channel, boolean> = { sms: !!m.phone, email: !!m.email, push: pushers.has(m.id) };
    const consented = channels.filter((c) => granted.has(`${m.id}:${CONSENT_FOR[c]}`));
    const usable = order.filter((c) => consented.includes(c) && reachable[c] && channelAllowed(m.prefs, "marketing", c));
    let skippedReason: string | null = null;
    if (consented.length === 0) skippedReason = "no_consent";
    else if (usable.length === 0) skippedReason = "no_channel";
    else if ((recent.get(m.id) ?? 0) > 0) skippedReason = "cap_recent";
    else if ((month.get(m.id) ?? 0) >= caps.marketingMaxPerMonth) skippedReason = "cap_month";
    return { member: m, channels: skippedReason ? [] : mode === "one_channel" ? usable.slice(0, 1) : usable, skippedReason };
  });
}

/** Marketing campaigns each customer received since `since` (one campaign counts once across channels). */
async function marketingSince(ids: string[], since: Date, excludeCampaignId?: string | null) {
  const rows = await db
    .select({ userId: outboundMessages.userId, n: sql<number>`count(distinct coalesce(${outboundMessages.campaignId}, ${outboundMessages.id}))::int` })
    .from(outboundMessages)
    .where(
      and(
        inArray(outboundMessages.userId, ids),
        eq(outboundMessages.kind, "marketing"),
        ne(outboundMessages.status, "cancelled"),
        sql`coalesce(${outboundMessages.sendAfter}, ${outboundMessages.createdAt}) >= ${since}`,
        excludeCampaignId ? sql`${outboundMessages.campaignId} is distinct from ${excludeCampaignId}` : undefined,
      ),
    )
    .groupBy(outboundMessages.userId);
  return new Map(rows.map((r) => [r.userId!, Number(r.n)]));
}

export type AudienceSummary = {
  matched: number;
  recipients: number;
  perChannel: Record<Channel, number>;
  skipped: Record<string, number>;
  sample: string[];
};

export function summarise(list: Eligibility[]): AudienceSummary {
  const perChannel: Record<Channel, number> = { sms: 0, email: 0, push: 0 };
  const skipped: Record<string, number> = {};
  for (const e of list) {
    if (e.skippedReason) skipped[e.skippedReason] = (skipped[e.skippedReason] ?? 0) + 1;
    for (const c of e.channels) perChannel[c]++;
  }
  const recipients = list.filter((e) => e.channels.length > 0);
  return {
    matched: list.length,
    recipients: recipients.length,
    perChannel,
    skipped,
    sample: recipients.slice(0, 5).map((e) => `${e.member.firstName} ${e.member.lastName}`.trim()),
  };
}

/** The first of the customer's cars matching the vehicle filter, for {pojazd} (spec §7). */
export async function firstMatchingCar(customerId: string, f: AudienceFilter) {
  const cars = await db.select().from(vehicles).where(and(eq(vehicles.currentOwnerId, customerId), eq(vehicles.status, "active"))).orderBy(asc(vehicles.createdAt));
  const v = f.vehicle;
  const match = cars.find(
    (c) =>
      (!v?.makes?.length || v.makes.some((m) => m.toLowerCase() === c.make.toLowerCase())) &&
      (!v?.models?.length || v.models.some((m) => m.toLowerCase() === c.model.toLowerCase())) &&
      (!v?.origins?.length || v.origins.includes(c.origin)),
  );
  return match ?? cars[0] ?? null;
}
