import { and, desc, eq, inArray, isNotNull, lt, or, sql } from "drizzle-orm";
import { recordAudit, SYSTEM, type AuditContext } from "../audit/log";
import { assertAdmin, assertRecentMfa, assertStaff, auditContext, type Actor } from "../authz/actor";
import { now } from "../clock";
import { db } from "../db/client";
import {
  authTokens,
  consents,
  contactLogs,
  customerProfiles,
  customerRequests,
  eventRsvps,
  jobRuns,
  mediaAssets,
  mileageReadings,
  outboundMessages,
  pushSubscriptions,
  recommendations,
  reminders,
  serviceItems,
  sessions,
  shortLinks,
  users,
  vehicles,
  visits,
} from "../db/schema";
import { DomainError } from "../errors";
import { assetDirKey, removeKey } from "../media/storage";
import { SECRET_TEMPLATE_KEYS } from "../messaging/template-defaults";
import { getSettings } from "../settings/service";

/**
 * RODO tools (spec §10, §14): consent history, export of a customer's data,
 * anonymisation (visit records stay for tax and warranty without personal
 * data; media are deleted), and the retention job.
 */

const UUID = /^[0-9a-f-]{36}$/i;

async function customer(id: string) {
  if (!UUID.test(id)) throw new DomainError("not_found");
  const [row] = await db.select().from(users).where(and(eq(users.id, id), eq(users.role, "customer"))).limit(1);
  if (!row) throw new DomainError("not_found");
  return row;
}

/** Every consent change of one customer, newest first (append-only record). */
export async function consentHistory(actor: Actor, customerId: string) {
  assertStaff(actor);
  await customer(customerId);
  const witness = sql<string | null>`(select first_name from users w where w.id = ${consents.witnessEmployeeId})`;
  return db
    .select({ type: consents.type, granted: consents.granted, at: consents.at, method: consents.method, policyVersion: consents.policyVersion, witness })
    .from(consents)
    .where(eq(consents.userId, customerId))
    .orderBy(desc(consents.at), desc(consents.createdAt));
}

/**
 * The customer's data as JSON (right of access). The customer's own copy
 * leaves out staff-only notes (spec §11: they never reach the customer) and
 * the text of sign-in messages.
 */
export async function exportCustomerData(actor: Actor, customerId: string) {
  const self = actor.user.role === "customer";
  if (self) {
    if (actor.user.id !== customerId) throw new DomainError("forbidden");
  } else {
    assertAdmin(actor);
  }
  const u = await customer(customerId);
  const [profile] = await db.select().from(customerProfiles).where(eq(customerProfiles.userId, customerId)).limit(1);
  const cars = await db.select().from(vehicles).where(eq(vehicles.currentOwnerId, customerId));
  const carIds = cars.map((c) => c.id);
  const myVisits = await db.select().from(visits).where(eq(visits.customerId, customerId));
  const visitIds = myVisits.map((v) => v.id);
  const [items, recs, rems, readings, media, messages, consentRows, requests, rsvps, contacts] = await Promise.all([
    visitIds.length ? db.select().from(serviceItems).where(inArray(serviceItems.visitId, visitIds)) : [],
    carIds.length ? db.select().from(recommendations).where(inArray(recommendations.vehicleId, carIds)) : [],
    carIds.length ? db.select().from(reminders).where(inArray(reminders.vehicleId, carIds)) : [],
    carIds.length ? db.select().from(mileageReadings).where(inArray(mileageReadings.vehicleId, carIds)) : [],
    visitIds.length
      ? db
          .select({ id: mediaAssets.id, type: mediaAssets.type, visitId: mediaAssets.visitId, caption: mediaAssets.caption, createdAt: mediaAssets.createdAt })
          .from(mediaAssets)
          .where(and(inArray(mediaAssets.visitId, visitIds), self ? eq(mediaAssets.visibleToCustomer, true) : undefined))
      : [],
    db.select().from(outboundMessages).where(eq(outboundMessages.userId, customerId)),
    db.select().from(consents).where(eq(consents.userId, customerId)),
    db.select().from(customerRequests).where(eq(customerRequests.customerId, customerId)),
    db.select().from(eventRsvps).where(eq(eventRsvps.customerId, customerId)),
    self ? [] : db.select().from(contactLogs).where(eq(contactLogs.customerId, customerId)),
  ]);
  const { passwordHash: _p, totpSecretEnc: _t, totpLastStep: _s, ...user } = u;
  const exported = {
    exportedAt: now().toISOString(),
    user,
    profile: self && profile ? { ...profile, staffNotes: undefined, vipNote: undefined } : profile,
    vehicles: self ? cars.map((c) => ({ ...c, notes: undefined })) : cars,
    mileageReadings: readings,
    visits: myVisits,
    serviceItems: self ? items.filter((i) => i.visibleToCustomer) : items,
    recommendations: self ? recs.filter((r) => r.visibleToCustomer) : recs,
    reminders: rems,
    media,
    consents: consentRows,
    messages: messages.map((m) => ({
      channel: m.channel,
      templateKey: m.templateKey,
      to: m.to,
      subject: m.subject,
      body: m.templateKey && SECRET_TEMPLATE_KEYS.has(m.templateKey) ? null : m.bodyRendered,
      status: m.status,
      createdAt: m.createdAt,
    })),
    requests,
    eventRsvps: rsvps,
    ...(self ? {} : { contactLogs: contacts }),
  };
  await recordAudit(db, auditContext(actor), { entity: "customer", entityId: customerId, action: "data_export", after: { self } });
  return exported;
}

async function deleteMediaRows(ids: string[]) {
  if (ids.length === 0) return 0;
  const rows = await db.delete(mediaAssets).where(inArray(mediaAssets.id, ids)).returning();
  await db.update(vehicles).set({ coverPhotoId: null }).where(inArray(vehicles.coverPhotoId, ids));
  for (const a of rows) {
    await removeKey(assetDirKey(a.id));
    if (!a.storageKey.startsWith("media/")) await removeKey(a.storageKey);
  }
  return rows.length;
}

/**
 * Anonymise a customer (spec §14): personal data removed, visit records kept
 * without it for tax and warranty, media deleted, sessions and links ended.
 * Consent and audit records stay (append-only, legal proof).
 */
async function anonymise(customerId: string, ctx: AuditContext, reason: string) {
  const cars = await db.select({ id: vehicles.id }).from(vehicles).where(eq(vehicles.currentOwnerId, customerId));
  const carIds = cars.map((c) => c.id);
  const visitIds = (await db.select({ id: visits.id }).from(visits).where(eq(visits.customerId, customerId))).map((v) => v.id);
  const media = await db
    .select({ id: mediaAssets.id })
    .from(mediaAssets)
    .where(
      or(
        visitIds.length ? inArray(mediaAssets.visitId, visitIds) : undefined,
        carIds.length ? and(inArray(mediaAssets.vehicleId, carIds), sql`${mediaAssets.visitId} is null`) : undefined,
      ) ?? sql`false`,
    );
  await db.transaction(async (tx) => {
    const at = now();
    await tx
      .update(users)
      .set({ firstName: "Klient", lastName: "usunięty", email: null, phone: null, photoUrl: null, status: "deactivated", deactivatedAt: at })
      .where(eq(users.id, customerId));
    await tx
      .update(customerProfiles)
      .set({ type: "private", companyName: null, nip: null, billingAddress: null, vip: false, vipNote: null, staffNotes: null, contactPersonId: null, notificationPrefs: {} })
      .where(eq(customerProfiles.userId, customerId));
    await tx.delete(sessions).where(eq(sessions.userId, customerId));
    await tx.delete(authTokens).where(eq(authTokens.userId, customerId));
    await tx.delete(pushSubscriptions).where(eq(pushSubscriptions.userId, customerId));
    await tx.update(shortLinks).set({ revokedAt: at }).where(eq(shortLinks.customerId, customerId));
    await tx.delete(eventRsvps).where(eq(eventRsvps.customerId, customerId));
    if (carIds.length) {
      await tx.update(vehicles).set({ vin: null, plate: null, plateNormalized: null, nickname: null, notes: null, coverPhotoId: null }).where(inArray(vehicles.id, carIds));
    }
    if (visitIds.length) await tx.update(visits).set({ customerRequest: null }).where(inArray(visits.id, visitIds));
    await tx
      .update(outboundMessages)
      .set({ to: "[usunięto]", subject: null, bodyRendered: "[usunięto]", htmlRendered: null })
      .where(eq(outboundMessages.userId, customerId));
    await tx
      .update(outboundMessages)
      .set({ status: "cancelled", error: "anonymised" })
      .where(and(eq(outboundMessages.userId, customerId), eq(outboundMessages.status, "queued")));
    await tx.update(customerRequests).set({ payload: {}, answer: null, outcome: "anonymised" }).where(eq(customerRequests.customerId, customerId));
    await tx.update(contactLogs).set({ note: null }).where(eq(contactLogs.customerId, customerId));
    await recordAudit(tx, ctx, { entity: "customer", entityId: customerId, action: "anonymise", reason });
  });
  // Files last: the rows are gone even if a file removal fails.
  return deleteMediaRows(media.map((m) => m.id));
}

/** Admin "Usuń dane klienta" — asks for 2FA again (spec §2). */
export async function anonymiseCustomer(actor: Actor, customerId: string, reason: string) {
  assertAdmin(actor);
  const { stepUpMinutes } = await getSettings("auth");
  assertRecentMfa(actor, stepUpMinutes);
  if (!reason.trim()) throw new DomainError("reason_required");
  const u = await customer(customerId);
  if (u.firstName === "Klient" && u.lastName === "usunięty" && !u.email && !u.phone) throw new DomainError("invalid_state");
  await anonymise(customerId, auditContext(actor), reason.trim());
  // Any open deletion request is done.
  await db
    .update(customerRequests)
    .set({ status: "closed", outcome: "anonymised", closedAt: now(), closedBy: actor.user.id })
    .where(and(eq(customerRequests.customerId, customerId), eq(customerRequests.type, "deletion"), inArray(customerRequests.status, ["new", "in_progress"])));
}

/**
 * Retention (spec §14, settings): media deleted N months after the visit
 * closed; customers anonymised N years after their last visit. Empty
 * settings ([BRAK]) switch a rule off.
 */
export async function applyRetention() {
  const r = await getSettings("retention");
  const [run] = await db.insert(jobRuns).values({ name: "retention", startedAt: now() }).returning();
  const stats = { media: 0, customers: 0 };
  if (r.mediaMonthsAfterClose) {
    const cutoff = sql`${now()}::timestamptz - make_interval(months => ${r.mediaMonthsAfterClose}::int)`;
    const old = await db
      .select({ id: mediaAssets.id })
      .from(mediaAssets)
      .innerJoin(visits, eq(visits.id, mediaAssets.visitId))
      .where(and(isNotNull(visits.deliveredAt), sql`${visits.deliveredAt} < ${cutoff}`));
    stats.media = await deleteMediaRows(old.map((m) => m.id));
  }
  if (r.recordsAnonymiseYears) {
    const cutoff = new Date(now().getTime() - r.recordsAnonymiseYears * 365.25 * 86_400_000);
    const stale = await db
      .select({ id: users.id })
      .from(users)
      .where(
        and(
          eq(users.role, "customer"),
          // Not anonymised yet: some contact detail is still there.
          or(isNotNull(users.phone), isNotNull(users.email)),
          lt(users.createdAt, cutoff),
          sql`coalesce((select max(coalesce(v.delivered_at, v.checked_in_at)) from visits v where v.customer_id = ${users.id}), ${users.createdAt}) < ${cutoff}`,
        ),
      );
    for (const s of stale) {
      stats.media += await anonymise(s.id, SYSTEM, "retention");
      stats.customers++;
    }
  }
  await db.update(jobRuns).set({ finishedAt: now(), stats }).where(eq(jobRuns.id, run.id));
  return stats;
}
