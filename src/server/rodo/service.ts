import { and, desc, eq, inArray, isNotNull, like, lt, or, sql } from "drizzle-orm";
import { recordAudit, SYSTEM, type AuditContext } from "../audit/log";
import { assertAdmin, assertRecentMfa, assertStaff, auditContext, type Actor } from "../authz/actor";
import { assertCustomerData } from "../authz/privacy";
import { releaseCustomerAppointments } from "../booking/service";
import { refreshCampaignStatus } from "../campaigns/send";
import { now } from "../clock";
import { db } from "../db/client";
import {
  appointments,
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
  progressUpdates,
  pushSubscriptions,
  quotes,
  recommendations,
  reminders,
  serviceItems,
  sessions,
  shortLinks,
  users,
  vehicleOwnerships,
  vehicles,
  visits,
  visitStatusChanges,
} from "../db/schema";
import { DomainError } from "../errors";
import { assetDirKey, removeKey } from "../media/storage";
import { SECRET_TEMPLATE_KEYS } from "../messaging/template-defaults";
import { getSettings } from "../settings/service";

/**
 * RODO tools (spec §10, §14): consent history, export of a customer's data,
 * anonymisation (visit records stay for tax and warranty without personal
 * data; media are deleted), and the retention job. Which table holds what,
 * and what happens to it, is listed in ./personal-data.ts.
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
  assertCustomerData(actor);
  await customer(customerId);
  const witness = sql<string | null>`(select first_name from users w where w.id = ${consents.witnessEmployeeId})`;
  return db
    .select({ type: consents.type, granted: consents.granted, at: consents.at, method: consents.method, policyVersion: consents.policyVersion, witness })
    .from(consents)
    .where(eq(consents.userId, customerId))
    .orderBy(desc(consents.at), desc(consents.createdAt));
}

/**
 * The customer's data as JSON (right of access). The admin's copy (an
 * access request; 2FA again) has every row. The customer's own copy is built
 * from allow-lists: what they gave us and what the app shows them — staff
 * notes, call notes, internal checks and employee ids never reach them
 * (spec §11), nor the text of sign-in messages.
 */
export async function exportCustomerData(actor: Actor, customerId: string) {
  const self = actor.user.role === "customer";
  if (self) {
    if (actor.user.id !== customerId) throw new DomainError("forbidden");
  } else {
    assertAdmin(actor);
    // A complete copy of someone's data (staff notes, call log, every message).
    const { stepUpMinutes } = await getSettings("auth");
    assertRecentMfa(actor, stepUpMinutes);
  }
  const u = await customer(customerId);
  const [profile] = await db.select().from(customerProfiles).where(eq(customerProfiles.userId, customerId)).limit(1);
  const cars = await db.select().from(vehicles).where(eq(vehicles.currentOwnerId, customerId));
  const carIds = cars.map((c) => c.id);
  const myVisits = await db.select().from(visits).where(eq(visits.customerId, customerId));
  const visitIds = myVisits.map((v) => v.id);
  const [items, recs, rems, readings, media, messages, consentRows, requests, rsvps, contacts, bookings, quoteRows, changes, updates, ownerships] = await Promise.all([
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
    db.select().from(appointments).where(eq(appointments.customerId, customerId)),
    visitIds.length ? db.select().from(quotes).where(inArray(quotes.visitId, visitIds)) : [],
    visitIds.length ? db.select().from(visitStatusChanges).where(inArray(visitStatusChanges.visitId, visitIds)) : [],
    visitIds.length
      ? db
          .select()
          .from(progressUpdates)
          .where(and(inArray(progressUpdates.visitId, visitIds), self ? eq(progressUpdates.visibleToCustomer, true) : undefined))
      : [],
    db.select().from(vehicleOwnerships).where(eq(vehicleOwnerships.customerId, customerId)),
  ]);
  const { passwordHash: _p, totpSecretEnc: _t, totpLastStep: _s, ...user } = u;
  const messageRows = messages.map((m) => ({
    channel: m.channel,
    templateKey: m.templateKey,
    to: m.to,
    subject: m.subject,
    body: m.templateKey && SECRET_TEMPLATE_KEYS.has(m.templateKey) ? null : m.bodyRendered,
    status: m.status,
    createdAt: m.createdAt,
  }));
  const ownershipRows = ownerships.map((o) => ({ vehicleId: o.vehicleId, from: o.from, to: o.to }));
  // Cars they owned before (detached or moved on): what and when only — the VIN and plate may be someone else's now.
  const formerIds = [...new Set(ownerships.filter((o) => o.to && !carIds.includes(o.vehicleId)).map((o) => o.vehicleId))];
  const formerCars = formerIds.length
    ? await db.select({ id: vehicles.id, make: vehicles.make, model: vehicles.model, modelYear: vehicles.modelYear }).from(vehicles).where(inArray(vehicles.id, formerIds))
    : [];
  const formerVehicles = ownerships
    .filter((o) => o.to && formerIds.includes(o.vehicleId))
    .flatMap((o) => {
      const car = formerCars.find((c) => c.id === o.vehicleId);
      return car ? [{ make: car.make, model: car.model, modelYear: car.modelYear, from: o.from, to: o.to }] : [];
    });
  const exported = self
    ? {
        exportedAt: now().toISOString(),
        user,
        profile: profile
          ? {
              type: profile.type,
              companyName: profile.companyName,
              nip: profile.nip,
              billingAddress: profile.billingAddress,
              preferredChannel: profile.preferredChannel,
              notificationPrefs: profile.notificationPrefs,
              inviteStatus: profile.inviteStatus,
              activatedAt: profile.activatedAt,
              createdAt: profile.createdAt,
            }
          : null,
        vehicles: cars.map(({ notes: _n, createdBy: _c, ...car }) => car),
        formerVehicles,
        ownerships: ownershipRows,
        mileageReadings: readings.map((r) => ({ vehicleId: r.vehicleId, value: r.value, unit: r.unit, valueKm: r.valueKm, readAt: r.readAt, source: r.source, visitId: r.visitId })),
        visits: myVisits.map((v) => ({
          id: v.id,
          number: v.number,
          previousNumber: v.previousNumber,
          vehicleId: v.vehicleId,
          status: v.status,
          checkedInAt: v.checkedInAt,
          eta: v.eta,
          deliveredAt: v.deliveredAt,
          mileageInKm: v.mileageInKm,
          mileageOutKm: v.mileageOutKm,
          customerRequest: v.customerRequest,
          // The customer's own decision: how and when, not the employee or their note.
          scopeApproval: v.scopeApproval ? { method: v.scopeApproval.method, at: v.scopeApproval.at } : null,
          partsShown: v.partsShown,
          summaryForCustomer: v.summaryForCustomer,
          isBackfill: v.isBackfill,
          externalWorkshopName: v.externalWorkshopName,
        })),
        statusChanges: changes.map((c) => ({ visitId: c.visitId, to: c.to, at: c.at })),
        progressUpdates: updates.map((p) => ({ visitId: p.visitId, text: p.text, stage: p.stage, publishedAt: p.publishedAt })),
        serviceItems: items
          .filter((i) => i.visibleToCustomer)
          .map((i) => ({
            id: i.id,
            visitId: i.visitId,
            vehicleId: i.vehicleId,
            name: i.name,
            kind: i.kind,
            component: i.component,
            description: i.description,
            parts: i.parts,
            labourNetGrosze: i.labourNetGrosze,
            partsNetGrosze: i.partsNetGrosze,
            vatRate: i.vatRate,
            grossGrosze: i.grossGrosze,
            performedAt: i.performedAt,
            torqueConfirmed: i.torqueConfirmed,
            approvalStatus: i.approvalStatus,
            approval: i.extraApproval ? { method: i.extraApproval.method, at: i.extraApproval.at } : null,
            nextDueDate: i.nextDueDate,
            nextDueKm: i.nextDueKm,
          })),
        recommendations: recs
          .filter((r) => r.visibleToCustomer)
          .map((r) => ({
            id: r.id,
            vehicleId: r.vehicleId,
            visitId: r.visitId,
            title: r.title,
            reason: r.reason,
            severity: r.severity,
            dueDate: r.dueDate,
            dueKm: r.dueKm,
            costMinGrosze: r.costMinGrosze,
            costMaxGrosze: r.costMaxGrosze,
            status: r.status,
            snoozedUntil: r.snoozedUntil,
            createdAt: r.createdAt,
          })),
        reminders: rems.map((r) => ({
          id: r.id,
          vehicleId: r.vehicleId,
          sourceType: r.sourceType,
          title: r.title,
          dueDate: r.dueDate,
          dueKm: r.dueKm,
          projectedDueDate: r.projectedDueDate,
          state: r.state,
          snoozedUntil: r.snoozedUntil,
          customerReportedDoneAt: r.customerReportedDoneAt,
          createdAt: r.createdAt,
        })),
        media,
        consents: consentRows.map((c) => ({ type: c.type, granted: c.granted, at: c.at, policyVersion: c.policyVersion, method: c.method })),
        messages: messageRows,
        requests: requests.map((r) => ({
          id: r.id,
          type: r.type,
          vehicleId: r.vehicleId,
          source: r.source,
          payload: r.payload,
          status: r.status,
          appointmentAt: r.appointmentAt,
          answer: r.answer,
          answeredAt: r.answeredAt,
          closedAt: r.closedAt,
          createdAt: r.createdAt,
        })),
        appointments: bookings.map((a) => ({
          id: a.id,
          vehicleId: a.vehicleId,
          day: a.day,
          arrivalTime: a.arrivalTime,
          endDay: a.endDay,
          services: a.services,
          what: a.what,
          note: a.note,
          status: a.status,
          source: a.source,
          cancelledAt: a.cancelledAt,
          cancelReason: a.cancelReason,
          visitId: a.visitId,
          createdAt: a.createdAt,
        })),
        quotes: quoteRows.map((q) => ({
          id: q.id,
          visitId: q.visitId,
          version: q.version,
          type: q.type,
          status: q.status,
          lines: q.lines.map((l) => ({
            name: l.name,
            kind: l.kind,
            component: l.component,
            description: l.description,
            parts: l.parts,
            netGrosze: l.labourNetGrosze + l.partsNetGrosze,
            vatRate: l.vatRate,
            grossGrosze: l.grossGrosze,
          })),
          netGrosze: q.netGrosze,
          grossGrosze: q.grossGrosze,
          reason: q.reason,
          message: q.message,
          validUntil: q.validUntil,
          sentAt: q.sentAt,
          // In the app: the customer's own note and device; recorded by staff: how and when only.
          decision: q.decision
            ? q.decision.method === "app"
              ? { method: q.decision.method, at: q.decision.at, note: q.decision.note ?? null, ip: q.decision.ip ?? null, userAgent: q.decision.userAgent ?? null }
              : { method: q.decision.method, at: q.decision.at }
            : null,
          decidedAt: q.decidedAt,
        })),
        eventRsvps: rsvps.map((r) => ({ eventId: r.eventId, status: r.status, guests: r.guests, vehicleId: r.vehicleId, checkedInAt: r.checkedInAt, createdAt: r.createdAt })),
      }
    : {
        exportedAt: now().toISOString(),
        user,
        profile,
        vehicles: cars,
        formerVehicles,
        ownerships: ownershipRows,
        mileageReadings: readings,
        visits: myVisits,
        statusChanges: changes,
        progressUpdates: updates,
        serviceItems: items,
        recommendations: recs,
        reminders: rems,
        media,
        consents: consentRows,
        messages: messageRows,
        requests,
        appointments: bookings,
        quotes: quoteRows,
        eventRsvps: rsvps,
        contactLogs: contacts,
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
 * Consent and audit records stay (append-only, legal proof). Table by table:
 * ./personal-data.ts.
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
  const cancelled = await db.transaction(async (tx) => {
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
      // Notes staff wrote after calls with the customer.
      await tx.update(reminders).set({ note: null }).where(inArray(reminders.vehicleId, carIds));
      await tx
        .update(reminders)
        .set({ closedReason: "declined" })
        .where(and(inArray(reminders.vehicleId, carIds), like(reminders.closedReason, "declined:%")));
      await tx.update(recommendations).set({ declinedReason: null }).where(inArray(recommendations.vehicleId, carIds));
    }
    if (visitIds.length) {
      await tx.update(visits).set({ customerRequest: null }).where(inArray(visits.id, visitIds));
      // Who decided, when and how stay as proof of the approval (R1/R2); the device, the note and the message go.
      await tx
        .update(quotes)
        .set({ decision: sql`${quotes.decision} - 'ip' - 'userAgent' - 'note'`, message: null })
        .where(inArray(quotes.visitId, visitIds));
    }
    await releaseCustomerAppointments(tx, customerId);
    await tx
      .update(outboundMessages)
      .set({ to: "[usunięto]", subject: null, bodyRendered: "[usunięto]", htmlRendered: null })
      .where(eq(outboundMessages.userId, customerId));
    const withdrawn = await tx
      .update(outboundMessages)
      .set({ status: "cancelled", error: "anonymised" })
      .where(and(eq(outboundMessages.userId, customerId), eq(outboundMessages.status, "queued")))
      .returning({ campaignId: outboundMessages.campaignId });
    await tx.update(customerRequests).set({ payload: {}, answer: null, outcome: "anonymised" }).where(eq(customerRequests.customerId, customerId));
    await tx.update(contactLogs).set({ note: null }).where(eq(contactLogs.customerId, customerId));
    await recordAudit(tx, ctx, { entity: "customer", entityId: customerId, action: "anonymise", reason });
    return withdrawn;
  });
  // A campaign whose last queued send was this customer's is finished now.
  for (const campaignId of new Set(cancelled.map((m) => m.campaignId).filter((x): x is string => !!x))) {
    await refreshCampaignStatus(campaignId);
  }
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
 * settings ([BRAK] until the owner confirms the policy) switch a rule off.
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
      .where(
        and(
          isNotNull(visits.deliveredAt),
          // Age counts from when the record and the file entered this system, not
          // from the visit's own date: a past record typed in from a paper card
          // today keeps the scans added to it (greatest() skips nulls).
          sql`greatest(${visits.deliveredAt}, ${visits.lockedAt}, ${mediaAssets.createdAt}) < ${cutoff}`,
        ),
      );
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
