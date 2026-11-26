import { and, desc, eq, inArray, lt, max } from "drizzle-orm";
import { addDaysToDay, warsawDay } from "@/lib/calendar";
import { formatMoney } from "@/lib/format";
import { sumTotals } from "@/lib/money";
import { vehicleLabel } from "@/lib/vehicle";
import { recordAudit } from "../audit/log";
import { assertCapability, assertStaff, auditContext, type Actor } from "../authz/actor";
import { hasCapability } from "../authz/capabilities";
import { now } from "../clock";
import { db, type Tx } from "../db/client";
import {
  customerRequests,
  mediaAssets,
  quotes,
  serviceItems,
  users,
  visits,
  type Approval,
  type QuoteDecision,
  type QuoteLine,
} from "../db/schema";
import { DomainError, validationError } from "../errors";
import { notifyCustomer } from "../notify/service";
import { syncVisitReminders } from "../reminders/lifecycle";
import { removeSourceReminder } from "../reminders/service";
import { getSettings } from "../settings/service";
import { syncItemReminder } from "../visits/items";
import { ACTIVE_STATUSES, transitionBlocker } from "../visits/rules";
import { customerVisitPath, diagnosisFacts, lockVisit, writeChange, type Visit } from "../visits/service";

/**
 * Online quotes (phase 3, package US-C06/C07, US-S04).
 *
 * - initial: the visit's items before the scope is approved. Sending moves the
 *   visit to "Wycena czeka na Twoją decyzję"; accepting records R1 (method
 *   "app", the customer, the device) and starts the repair.
 * - additional: items added after approval and marked "pending" (R2), with a
 *   reason and photos or video. Accepting approves them; rejecting declines
 *   them (not done, not billed).
 * The lines are a copy of the items at sending time; while a quote waits, its
 * items can't change (withdraw it first). Quotes expire after a set number of
 * days; a rejection becomes a call-back request in "Do kontaktu".
 */

export type Quote = typeof quotes.$inferSelect;
type Item = typeof serviceItems.$inferSelect;
export type QuoteType = Quote["type"];

const UUID = /^[0-9a-f-]{36}$/i;
/** quote_pending: a new version after the previous one expired. */
const SENDABLE_INITIAL = ["checked_in", "diagnosing", "on_hold", "quote_pending"];
const SENDABLE_ADDITIONAL = ["in_progress", "waiting_parts", "on_hold"];

function toLine(i: Item): QuoteLine {
  return {
    itemId: i.id,
    name: i.name,
    kind: i.kind,
    component: i.component,
    description: i.description,
    parts: i.parts,
    labourHours: i.labourHours,
    labourNetGrosze: i.labourNetGrosze,
    partsNetGrosze: i.partsNetGrosze,
    vatRate: i.vatRate,
    grossGrosze: i.grossGrosze,
  };
}

async function openQuotes(tx: Tx, visitId: string) {
  return tx.select().from(quotes).where(and(eq(quotes.visitId, visitId), eq(quotes.status, "sent")));
}

/**
 * The items a new quote of this type would hold: before approval, everything
 * the customer sees; after, the pending extra work not already in an open
 * additional quote. Hidden items with a cost are reported, never sent.
 */
async function candidates(tx: Tx, visitId: string, type: QuoteType) {
  const items = await tx.select().from(serviceItems).where(eq(serviceItems.visitId, visitId)).orderBy(serviceItems.sortOrder, serviceItems.createdAt);
  if (type === "initial") {
    const approved = items.filter((i) => i.approvalStatus === "approved");
    return {
      items: approved.filter((i) => i.visibleToCustomer),
      hiddenWithCost: approved.filter((i) => !i.visibleToCustomer && i.grossGrosze > 0).length,
    };
  }
  const inOpen = new Set((await openQuotes(tx, visitId)).flatMap((q) => q.lines.map((l) => l.itemId)));
  return { items: items.filter((i) => i.approvalStatus === "pending" && !inOpen.has(i.id)), hiddenWithCost: 0 };
}

/** A line without its money, for staff without costs.view (spec §2). */
const maskLine = (l: QuoteLine): QuoteLine => ({ ...l, labourNetGrosze: 0, partsNetGrosze: 0, vatRate: 0, grossGrosze: 0 });

/**
 * Staff preview of the next quote of each type, and every quote of the visit.
 * A quote is prices: without costs.view the amounts are blanked here, not
 * only hidden on the screen (`canSeeCosts` tells the panel to leave them out).
 */
export async function quotesForStaff(actor: Actor, visitId: string) {
  assertStaff(actor);
  const canSeeCosts = hasCapability(actor.user, "costs.view");
  return db.transaction(async (tx) => {
    // Sequential: one connection.
    const initial = await candidates(tx, visitId, "initial");
    const additional = await candidates(tx, visitId, "additional");
    const all = await tx.select().from(quotes).where(eq(quotes.visitId, visitId)).orderBy(desc(quotes.version));
    const deciders = [...new Set(all.flatMap((q) => [q.sentBy, q.decision?.by]).filter((x): x is string => !!x))];
    const names = deciders.length
      ? new Map((await tx.select({ id: users.id, firstName: users.firstName, role: users.role }).from(users).where(inArray(users.id, deciders))).map((u) => [u.id, u]))
      : new Map<string, { id: string; firstName: string; role: string }>();
    const lines = (items: Item[]) => (canSeeCosts ? items.map(toLine) : items.map((i) => maskLine(toLine(i))));
    const totals = (items: Item[]) => (canSeeCosts ? sumTotals(items) : null);
    return {
      canSeeCosts,
      next: {
        initial: { lines: lines(initial.items), totals: totals(initial.items), hiddenWithCost: initial.hiddenWithCost },
        additional: { lines: lines(additional.items), totals: totals(additional.items) },
      },
      quotes: canSeeCosts ? all : all.map((q) => ({ ...q, netGrosze: 0, grossGrosze: 0, lines: q.lines.map(maskLine) })),
      names,
    };
  });
}

export type SendQuoteInput = { type: QuoteType; message?: string | null; reason?: string | null; mediaIds?: string[] };

/** Send a quote to the customer (US-S04). Needs costs.edit: a quote is a price. */
export async function sendQuote(actor: Actor, visitId: string, input: SendQuoteInput) {
  assertStaff(actor);
  assertCapability(actor, "costs.edit");
  if (input.type !== "initial" && input.type !== "additional") throw validationError([{ field: "type", code: "invalid" }]);
  const reason = input.reason?.trim() || null;
  if (input.type === "additional" && !reason) throw validationError([{ field: "reason", code: "required" }]);
  return db.transaction(async (tx) => {
    const { visit, vehicle } = await lockVisit(tx, visitId);
    if (visit.lockedAt || visit.isBackfill) throw new DomainError("visit_locked");
    const open = await openQuotes(tx, visitId);
    if (input.type === "initial") {
      if (visit.scopeApproval) throw new DomainError("invalid_state");
      if (open.some((q) => q.type === "initial")) throw new DomainError("quote_open_locked");
      if (!SENDABLE_INITIAL.includes(visit.status)) throw new DomainError("invalid_state");
      // The same checks as moving on from diagnosis: R7 protection, R3 video or reason (also from "Wstrzymane").
      if (visit.status !== "quote_pending") {
        const { intake } = await getSettings("checklists", tx);
        const blocker = transitionBlocker({
          from: visit.status,
          to: "quote_pending",
          requiredIntake: intake,
          checkedIntake: visit.intakeChecklist?.checked ?? [],
          hasScopeApproval: false,
          ...(await diagnosisFacts(tx, visit)),
          hasNoVideoReason: !!visit.diagnosisNoVideoReason?.trim(),
          via: "quote",
        });
        if (blocker) throw new DomainError(blocker);
      }
    } else {
      if (!visit.scopeApproval || !SENDABLE_ADDITIONAL.includes(visit.status)) throw new DomainError("invalid_state");
    }
    const { items } = await candidates(tx, visitId, input.type);
    if (items.length === 0) throw new DomainError("quote_empty");
    // F4: a quote with no amount at all never reaches the customer (nor "0,00 zł" in {kwota}).
    if (sumTotals(items).gross === 0) throw new DomainError("quote_no_price");

    // Only the visit's own customer-visible, processed media.
    const wanted = [...new Set((input.mediaIds ?? []).filter((id) => UUID.test(id)))];
    const media = wanted.length
      ? await tx
          .select({ id: mediaAssets.id })
          .from(mediaAssets)
          .where(and(inArray(mediaAssets.id, wanted), eq(mediaAssets.visitId, visitId), eq(mediaAssets.visibleToCustomer, true), eq(mediaAssets.status, "ready")))
      : [];

    const [{ last }] = await tx.select({ last: max(quotes.version) }).from(quotes).where(eq(quotes.visitId, visitId));
    const { validityDays } = await getSettings("quotes", tx);
    const totals = sumTotals(items);
    const at = now();
    const [quote] = await tx
      .insert(quotes)
      .values({
        visitId,
        version: (last ?? 0) + 1,
        type: input.type,
        lines: items.map(toLine),
        netGrosze: totals.net,
        grossGrosze: totals.gross,
        reason,
        message: input.message?.trim() || null,
        mediaIds: media.map((m) => m.id),
        validUntil: addDaysToDay(warsawDay(at), validityDays),
        sentAt: at,
        sentBy: actor.user.id,
        createdBy: actor.user.id,
      })
      .returning();
    if (input.type === "initial" && visit.status !== "quote_pending") {
      await tx.update(visits).set({ status: "quote_pending" }).where(eq(visits.id, visitId));
      await writeChange(tx, visitId, visit.status, "quote_pending", actor.user.id, null);
    }
    const [customer] = await tx.select({ firstName: users.firstName }).from(users).where(eq(users.id, visit.customerId)).limit(1);
    await notifyCustomer(tx, {
      customerId: visit.customerId,
      templateKey: input.type === "initial" ? "quote_ready" : "quote_additional",
      vars: {
        imię: customer?.firstName ?? "",
        pojazd: vehicleLabel(vehicle),
        kwota: formatMoney(totals.gross),
        termin: quote.validUntil.split("-").reverse().join("."),
        powód: reason,
      },
      path: customerVisitPath(vehicle.id, visitId),
      scope: { type: "visit", visitId },
      senderId: actor.user.id,
    });
    await recordAudit(tx, auditContext(actor), {
      entity: "quote",
      entityId: quote.id,
      action: "send",
      after: { visitId, type: quote.type, version: quote.version, gross: quote.grossGrosze, lines: quote.lines.length, validUntil: quote.validUntil },
    });
    return quote;
  });
}

type DecisionInput = { accept: boolean; note?: string | null };

/** A quote can be decided only on a visit still in the workshop (not cancelled, not handed over). */
const decidable = (visit: Visit) => !visit.lockedAt && ACTIVE_STATUSES.includes(visit.status);

/**
 * The decision itself, shared by the customer (in the app) and staff
 * (recording a phone or in-person decision — the R1 exception in the package).
 * The caller holds both locks (lockQuote).
 */
async function applyDecision(tx: Tx, visit: Visit, quote: Quote, input: DecisionInput, decision: QuoteDecision, actor: Actor) {
  if (quote.status !== "sent" || !decidable(visit)) throw new DomainError("quote_not_open");
  if (quote.validUntil < warsawDay(now())) throw new DomainError("quote_expired");
  const approval: Approval = {
    method: decision.method,
    at: decision.at,
    employeeId: decision.method === "app" ? null : decision.by,
    customerId: visit.customerId,
    quoteId: quote.id,
    note: decision.note ?? null,
  };
  const itemIds = quote.lines.map((l) => l.itemId);

  if (quote.type === "initial") {
    if (input.accept) {
      await tx.update(visits).set({ scopeApproval: approval }).where(eq(visits.id, visit.id));
      // US-C06: after acceptance the repair starts.
      if (visit.status === "quote_pending") {
        await tx.update(visits).set({ status: "in_progress" }).where(eq(visits.id, visit.id));
        await writeChange(tx, visit.id, "quote_pending", "in_progress", decision.by, null);
      }
    } else if (visit.status === "quote_pending") {
      await tx.update(visits).set({ status: "on_hold" }).where(eq(visits.id, visit.id));
      await writeChange(tx, visit.id, "quote_pending", "on_hold", decision.by, decision.note ?? null);
    }
  } else {
    const pending = await tx
      .select()
      .from(serviceItems)
      .where(and(eq(serviceItems.visitId, visit.id), inArray(serviceItems.id, itemIds), eq(serviceItems.approvalStatus, "pending")));
    for (const item of pending) {
      const [updated] = await tx
        .update(serviceItems)
        .set(input.accept ? { approvalStatus: "approved", extraApproval: approval } : { approvalStatus: "declined" })
        .where(eq(serviceItems.id, item.id))
        .returning();
      if (input.accept) await syncItemReminder(tx, updated, decision.by);
      else await removeSourceReminder(tx, "item", item.id);
    }
  }
  // Agreed or declined work: the car's reminders (and recommendations its items resolve) follow.
  await syncVisitReminders(tx, visit.id, decision.by);

  const [saved] = await tx
    .update(quotes)
    .set({ status: input.accept ? "accepted" : "rejected", decision, decidedAt: new Date(decision.at) })
    .where(eq(quotes.id, quote.id))
    .returning();
  // A "no" from the app is a call-back for the team.
  if (!input.accept && decision.method === "app") {
    await tx.insert(customerRequests).values({
      customerId: visit.customerId,
      vehicleId: visit.vehicleId,
      type: "quote",
      source: "app",
      sourceId: quote.id,
      payload: { quoteId: quote.id, visitId: visit.id, note: decision.note ?? null },
      createdBy: decision.by,
    });
  }
  await recordAudit(tx, auditContext(actor), {
    entity: "quote",
    entityId: quote.id,
    action: input.accept ? "accept" : "reject",
    before: { status: quote.status },
    after: { status: saved.status, decision },
  });
  return saved;
}

/**
 * The visit first, then the quote: the same order as every visit change
 * (scope approval, cancelling, sending), so two of them never deadlock.
 */
async function lockQuote(tx: Tx, quoteId: string) {
  if (!UUID.test(quoteId)) throw new DomainError("not_found");
  const [ref] = await tx.select({ visitId: quotes.visitId }).from(quotes).where(eq(quotes.id, quoteId)).limit(1);
  if (!ref) throw new DomainError("not_found");
  const { visit } = await lockVisit(tx, ref.visitId);
  const [quote] = await tx.select().from(quotes).where(eq(quotes.id, quoteId)).for("update").limit(1);
  if (!quote) throw new DomainError("not_found");
  return { visit, quote };
}

/** "Akceptuję" / "Odrzucam" by the customer in the app (US-C06): who, when, IP and device. */
export async function decideQuote(actor: Actor, quoteId: string, input: DecisionInput) {
  if (actor.user.role !== "customer") throw new DomainError("forbidden");
  const note = input.note?.trim().slice(0, 1000) || null;
  return db.transaction(async (tx) => {
    const { visit, quote } = await lockQuote(tx, quoteId);
    // Only the customer of that visit; anyone else sees nothing.
    if (visit.customerId !== actor.user.id) throw new DomainError("not_found");
    const decision: QuoteDecision = { by: actor.user.id, at: now().toISOString(), method: "app", note, ip: actor.ip, userAgent: actor.userAgent };
    return applyDecision(tx, visit, quote, { accept: input.accept, note }, decision, actor);
  });
}

/** A decision the customer gave by phone, in person or by SMS, recorded by staff. */
export async function recordQuoteDecision(
  actor: Actor,
  quoteId: string,
  input: DecisionInput & { method: "phone" | "in_person" | "sms" },
) {
  assertStaff(actor);
  if (!["phone", "in_person", "sms"].includes(input.method)) throw validationError([{ field: "method", code: "invalid" }]);
  const note = input.note?.trim() || null;
  return db.transaction(async (tx) => {
    const { visit, quote } = await lockQuote(tx, quoteId);
    const decision: QuoteDecision = { by: actor.user.id, at: now().toISOString(), method: input.method, note };
    return applyDecision(tx, visit, quote, { accept: input.accept, note }, decision, actor);
  });
}

/** Take a waiting quote back (to change it); an initial one returns the visit to diagnosis. */
export async function withdrawQuote(actor: Actor, quoteId: string) {
  assertStaff(actor);
  await db.transaction(async (tx) => {
    const { visit, quote } = await lockQuote(tx, quoteId);
    if (quote.status !== "sent") throw new DomainError("quote_not_open");
    await tx.update(quotes).set({ status: "withdrawn" }).where(eq(quotes.id, quote.id));
    if (quote.type === "initial" && visit.status === "quote_pending") {
      await tx.update(visits).set({ status: "diagnosing" }).where(eq(visits.id, visit.id));
      await writeChange(tx, visit.id, "quote_pending", "diagnosing", actor.user.id, null);
    }
    await recordAudit(tx, auditContext(actor), { entity: "quote", entityId: quote.id, action: "withdraw", before: { status: "sent" }, after: { status: "withdrawn" } });
  });
}

/** Daily: waiting quotes past their date expire (the customer asks for a new one). */
export async function expireQuotes() {
  const rows = await db
    .update(quotes)
    .set({ status: "expired" })
    .where(and(eq(quotes.status, "sent"), lt(quotes.validUntil, warsawDay(now()))))
    .returning({ id: quotes.id });
  return rows.length;
}

/** The visit's quotes for its customer, with the media shown alongside. */
export async function quotesForCustomer(visitId: string) {
  return db.select().from(quotes).where(and(eq(quotes.visitId, visitId), inArray(quotes.status, ["sent", "accepted", "rejected", "expired"]))).orderBy(desc(quotes.version));
}

/** Open quotes across the workshop: today's counts and "W warsztacie". */
export async function openQuoteVisitIds() {
  const rows = await db.select({ visitId: quotes.visitId, type: quotes.type }).from(quotes).where(eq(quotes.status, "sent"));
  return rows;
}
