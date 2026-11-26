import { and, asc, eq, ne, sql, type SQL } from "drizzle-orm";
import { recordAudit } from "../audit/log";
import { assertAdmin, assertRecentMfa, auditContext, type Actor } from "../authz/actor";
import { db } from "../db/client";
import { customerProfiles, users } from "../db/schema";
import { getSettings } from "../settings/service";

/**
 * Klienci (spec §9 admin tools): customer list with filters — VIP, no
 * consent, not activated — and CSV export.
 */
export type CustomerListFilter = { q?: string | null; vip?: boolean; noConsent?: boolean; notActivated?: boolean };

const latest = (type: string) =>
  sql<boolean>`coalesce((select c.granted from consents c where c.user_id = ${users.id} and c.type = ${type} order by c.at desc, c.created_at desc limit 1), false)`;

function listWhere(f: CustomerListFilter) {
  const conds: SQL[] = [eq(users.role, "customer"), ne(users.status, "deactivated")];
  if (f.vip) conds.push(eq(customerProfiles.vip, true));
  if (f.notActivated) conds.push(ne(customerProfiles.inviteStatus, "activated"));
  if (f.noConsent) conds.push(sql`not ${latest("service_reminders")} and not ${latest("marketing_sms")} and not ${latest("marketing_email")}`);
  if (f.q?.trim()) {
    const q = `%${f.q.trim().replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    conds.push(sql`(jkn_fold(${users.firstName} || ' ' || ${users.lastName}) like jkn_fold(${q}) or coalesce(${users.phone}, '') like ${q.replace(/\s/g, "")} or coalesce(${users.email}, '') ilike ${q})`);
  }
  return and(...conds);
}

/** How many customers match (the list itself is paged). */
export async function countCustomers(actor: Actor, f: CustomerListFilter) {
  assertAdmin(actor);
  const [{ n }] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(users)
    .innerJoin(customerProfiles, eq(customerProfiles.userId, users.id))
    .where(listWhere(f));
  return n;
}

export async function listCustomers(actor: Actor, f: CustomerListFilter, limit = 200, offset = 0) {
  assertAdmin(actor);
  return db
    .select({
      id: users.id,
      firstName: users.firstName,
      lastName: users.lastName,
      phone: users.phone,
      email: users.email,
      createdAt: users.createdAt,
      vip: customerProfiles.vip,
      type: customerProfiles.type,
      companyName: customerProfiles.companyName,
      inviteStatus: customerProfiles.inviteStatus,
      serviceReminders: latest("service_reminders"),
      marketingSms: latest("marketing_sms"),
      marketingEmail: latest("marketing_email"),
      cars: sql<number>`(select count(*)::int from vehicles v where v.current_owner_id = ${users.id} and v.status = 'active')`,
      lastVisit: sql<Date | null>`(select max(coalesce(v.delivered_at, v.checked_in_at)) from visits v where v.customer_id = ${users.id})`,
    })
    .from(users)
    .innerJoin(customerProfiles, eq(customerProfiles.userId, users.id))
    .where(listWhere(f))
    .orderBy(asc(users.lastName), asc(users.firstName), asc(users.id))
    .limit(limit)
    .offset(offset);
}

/** CSV of the filtered list (UTF-8 BOM, ";"); the export is audited. */
export async function customersCsv(actor: Actor, f: CustomerListFilter) {
  assertAdmin(actor);
  // A bulk copy of personal data: 2FA again, here as well as in the route.
  const { stepUpMinutes } = await getSettings("auth");
  assertRecentMfa(actor, stepUpMinutes);
  const rows = await listCustomers(actor, f, 10_000);
  const cell = (v: unknown) => {
    let s = v == null ? "" : v instanceof Date ? v.toISOString() : String(v);
    if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return `"${s.replace(/"/g, '""')}"`;
  };
  const header = ["imię", "nazwisko", "firma", "telefon", "email", "VIP", "konto", "przypomnienia", "SMS marketing", "e-mail marketing", "auta", "ostatnie zlecenie"];
  const lines = rows.map((r) =>
    [r.firstName, r.lastName, r.companyName, r.phone, r.email, r.vip ? "tak" : "", r.inviteStatus, r.serviceReminders ? "tak" : "nie", r.marketingSms ? "tak" : "nie", r.marketingEmail ? "tak" : "nie", r.cars, r.lastVisit ? new Date(r.lastVisit).toISOString().slice(0, 10) : ""]
      .map(cell)
      .join(";"),
  );
  await recordAudit(db, auditContext(actor), { entity: "customer", action: "export_list", after: { filter: f, rows: rows.length } });
  return `﻿${[header.map(cell).join(";"), ...lines].join("\r\n")}\r\n`;
}
