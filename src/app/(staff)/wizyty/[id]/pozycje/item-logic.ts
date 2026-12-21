import { addMonthsToDay, nextSeasonStart, warsawDay } from "@/lib/calendar";

/**
 * Pure rules of the item form (client-safe, unit-tested): the defaults of a
 * new item, the next date from the catalogue, and when a stored draft may
 * come back.
 */

/** A catalogue action as the item forms see it: with this car's effective interval (withVehicleIntervals). */
export type CatalogAction = {
  id: string;
  namePl: string;
  categoryId: string;
  defaultKind: string;
  intervalMonths: number | null;
  intervalKm: number | null;
  /** Seasonal actions (MM-DD): next due is the next season start. */
  seasonStart: string | null;
  requiresTorque: boolean;
  /** "vehicle": the interval is this car's own (F7), not the catalogue's. */
  intervalSource?: "catalog" | "vehicle";
};

/** The form's values, all as typed. */
export type ItemDraft = {
  serviceActionId: string;
  name: string;
  kind: string;
  component: string;
  description: string;
  parts: { name: string; brand: string; partNo: string; qty: string }[];
  labourHours: string;
  labourNet: string;
  partsNet: string;
  vatRate: string;
  /** The top of a price range, gross ("" = one price). */
  grossMax: string;
  /** "Koszt szacunkowy" for the customer. */
  priceEstimated: boolean;
  performedBy: string;
  performedAt: string;
  torqueConfirmed: boolean;
  extraMethod: string;
  extraAt: string;
  extraNote: string;
  nextDueDate: string;
  nextDueKm: string;
  visibleToCustomer: boolean;
  resolvesRecommendationId: string;
  editReason: string;
};

/**
 * Who did a new item and when, by default. Before the customer agrees to the
 * scope the work is only proposed (a quote): nobody has done it yet. A past
 * record (paper card, another workshop) was done on the visit's date, by
 * someone we may not know — never the person typing it in.
 */
export function newItemDefaults(
  visit: { isBackfill: boolean; scopeApproved: boolean; checkedInAt: Date },
  actorId: string,
  today: string,
): { performedAt: string; performedBy: string } {
  if (visit.isBackfill) return { performedAt: warsawDay(visit.checkedInAt), performedBy: "" };
  if (!visit.scopeApproved) return { performedAt: "", performedBy: "" };
  return { performedAt: today, performedBy: actorId };
}

/** The catalogue's next date for work done on `day` (seasonal: the next season start); null without an interval. */
export function dueFrom(day: string, a: { intervalMonths: number | null; seasonStart: string | null } | null) {
  return a?.seasonStart ? nextSeasonStart(day, a.seasonStart) : a?.intervalMonths ? addMonthsToDay(day, a.intervalMonths) : null;
}

/** Another date the work was done: the next date follows it, unless it was set by hand. */
export function nextDueAfterDateChange(
  prev: Pick<ItemDraft, "performedAt" | "nextDueDate">,
  day: string,
  a: { intervalMonths: number | null; seasonStart: string | null } | null,
  today: string,
) {
  const was = dueFrom(prev.performedAt || today, a);
  const next = dueFrom(day || today, a);
  return was != null && next != null && prev.nextDueDate === was ? next : prev.nextDueDate;
}

// ------------------------------------------------------------------- drafts

/**
 * A draft in localStorage remembers the values it was started from (`base`):
 * it comes back only while the item still has exactly those values, so a copy
 * left on one device never overwrites a later change. `submitted`: a save was
 * sent with these values (with the item ids the visit had then); the next
 * edit after a failed save clears it.
 */
export type StoredDraft<T = ItemDraft> = { v: 2; at: number; base: T; draft: T; submitted?: { known: string[] }; batchId?: string };

export const DRAFT_PREFIX = "jkn-draft-item-";
export const DRAFT_MAX_AGE_MS = 30 * 86_400_000;

/** One draft per item; a new item's blank form, each catalogue pre-fill and each duplicate keep their own. */
export function draftKey(visitId: string, itemId: string | null, prefill: string | null) {
  return `${DRAFT_PREFIX}${visitId}-${itemId ?? (prefill ? `new-${prefill}` : "new")}`;
}

/** Key order does not matter for "the same values". */
function canonical(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(canonical);
  if (v && typeof v === "object") {
    return Object.fromEntries(Object.keys(v).sort().map((k) => [k, canonical((v as Record<string, unknown>)[k])]));
  }
  return v;
}

export const sameValues = (a: unknown, b: unknown) => JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));

export function readDraft<T = ItemDraft>(raw: string | null): StoredDraft<T> | null {
  if (!raw) return null;
  try {
    const x = JSON.parse(raw) as Partial<StoredDraft<T>> | null;
    // Earlier versions stored the bare form values, without what they were based on: never restored.
    return x && x.v === 2 && typeof x.at === "number" && x.base && x.draft ? (x as StoredDraft<T>) : null;
  } catch {
    return null;
  }
}

export function storedDraft<T = ItemDraft>(base: T, draft: T, at: number, known?: string[], batchId?: string): string {
  const value: StoredDraft<T> = { v: 2, at, base, draft, ...(known ? { submitted: { known } } : {}), ...(batchId ? { batchId } : {}) };
  return JSON.stringify(value);
}

/**
 * Whether a stored draft comes back over the form's current values. Not when
 * the item has other values than the draft started from (saved since, or
 * changed by someone else), when it holds nothing new, or when the new item
 * its interrupted save would have added is on the visit after all.
 */
export function restorable(
  stored: StoredDraft,
  form: { initial: ItemDraft; itemId: string | null; visitItems: { id: string; name: string }[] },
) {
  if (!sameValues(stored.base, form.initial) || sameValues(stored.draft, form.initial)) return false;
  const known = stored.submitted?.known;
  if (!form.itemId && known) {
    const name = stored.draft.name.trim();
    if (form.visitItems.some((i) => !known.includes(i.id) && i.name.trim() === name)) return false;
  }
  return true;
}

/** Drafts nobody came back to (or in an older format) don't pile up. */
export function purgeOldDrafts(storage: Storage, nowMs: number) {
  for (let i = storage.length - 1; i >= 0; i--) {
    const k = storage.key(i);
    if (!k?.startsWith(DRAFT_PREFIX)) continue;
    const stored = readDraft(storage.getItem(k));
    if (!stored || nowMs - stored.at > DRAFT_MAX_AGE_MS) storage.removeItem(k);
  }
}
