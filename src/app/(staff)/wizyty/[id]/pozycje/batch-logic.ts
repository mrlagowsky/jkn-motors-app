import { nextDueFor } from "@/lib/intervals";
import { grossOf, parseMoneyInput } from "@/lib/money";
import { toKm } from "@/lib/vehicle";
import { DRAFT_PREFIX, sameValues, type CatalogAction, type StoredDraft } from "./item-logic";

/**
 * Pure rules of "Dodaj pozycje" — several pozycje in one go, on a zlecenie or
 * in the one-screen historic entry (owner feedback 26.11.2026). Client-safe
 * and unit-tested: search with Polish letters folded, picking and unpicking
 * catalogue actions, the next-due preview, what is sent, and drafts.
 */

export const MAX_BATCH_LINES = 30;

export type PartDraft = { name: string; brand: string; partNo: string; qty: string };

/** One selected pozycja, all as typed. */
export type BatchLine = {
  /** Stable per form: "a-<actionId>" for a catalogue action, "c-<n>" for an own pozycja. */
  uid: string;
  /** "" for an own pozycja. */
  serviceActionId: string;
  name: string;
  kind: string;
  component: string;
  description: string;
  parts: PartDraft[];
  labourHours: string;
  labourNet: string;
  partsNet: string;
  /** The top of a price range, gross ("" = one price). */
  grossMax: string;
  /** "Koszt szacunkowy" for the customer. */
  priceEstimated: boolean;
  torqueConfirmed: boolean;
  /** null: from the car's interval (the server counts it the same way); set: typed by hand ("" = none). */
  due: { date: string; km: string } | null;
  visible: boolean;
  resolvesRecommendationId: string;
};

/** What all selected pozycje share. */
export type BatchShared = {
  performedBy: string;
  /** "" = today (or, before the scope is approved, not done yet). Never sent for a historic entry. */
  performedAt: string;
  vatRate: string;
  visibleToCustomer: boolean;
  /** R2 once for the batch: "in_scope" preselected (owner decision 26.11.2026). */
  extraMethod: string;
  extraAt: string;
  extraNote: string;
};

export type BatchDraft = { lines: BatchLine[]; shared: BatchShared; nextCustom: number };

export type StaffOption = { id: string; firstName: string; lastName: string };

/** Colleagues by first name; the surname only where the directory gives one (the workshop view masks it). */
export const staffName = (s: StaffOption) => (s.lastName?.trim() ? `${s.firstName} ${s.lastName.trim()}` : s.firstName);

// ------------------------------------------------------------------ search

/** "Płyn hamulcowy" → "plyn hamulcowy": lower case without Polish letters (and other accents). */
export function foldPolish(text: string): string {
  return text
    .toLowerCase()
    .replace(/ł/g, "l")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "");
}

/** Every word typed appears somewhere in the name ("plyn ham" finds "Płyn hamulcowy"). */
export function matchesSearch(name: string, query: string): boolean {
  const words = foldPolish(query).split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  const hay = foldPolish(name);
  return words.every((w) => hay.includes(w));
}

// ------------------------------------------------------------------- lines

export function lineFromAction(action: Pick<CatalogAction, "id" | "namePl" | "defaultKind">, visible: boolean): BatchLine {
  return {
    uid: `a-${action.id}`,
    serviceActionId: action.id,
    name: action.namePl,
    kind: action.defaultKind,
    component: "",
    description: "",
    parts: [],
    labourHours: "",
    labourNet: "",
    partsNet: "",
    grossMax: "",
    priceEstimated: false,
    torqueConfirmed: false,
    due: null,
    visible,
    resolvesRecommendationId: "",
  };
}

/** "+ Wpisz własną pozycję": a free line of kind "other". */
export function addCustomLine(draft: BatchDraft): BatchDraft {
  const line: BatchLine = { ...lineFromAction({ id: "", namePl: "", defaultKind: "other" }, draft.shared.visibleToCustomer), uid: `c-${draft.nextCustom}` };
  return { ...draft, lines: [...draft.lines, line], nextCustom: draft.nextCustom + 1 };
}

/** Tick or untick a catalogue action: one line per action (one reminder per action). */
export function toggleAction(draft: BatchDraft, action: Pick<CatalogAction, "id" | "namePl" | "defaultKind">): BatchDraft {
  if (draft.lines.some((l) => l.serviceActionId === action.id)) {
    return { ...draft, lines: draft.lines.filter((l) => l.serviceActionId !== action.id) };
  }
  return { ...draft, lines: [...draft.lines, lineFromAction(action, draft.shared.visibleToCustomer)] };
}

export function removeLine(draft: BatchDraft, uid: string): BatchDraft {
  return { ...draft, lines: draft.lines.filter((l) => l.uid !== uid) };
}

export function updateLine(draft: BatchDraft, uid: string, patch: Partial<BatchLine>): BatchDraft {
  return { ...draft, lines: draft.lines.map((l) => (l.uid === uid ? { ...l, ...patch } : l)) };
}

/** "Widoczne dla klienta" for all: every line follows, and so do lines added later. */
export function setAllVisible(draft: BatchDraft, visible: boolean): BatchDraft {
  return { ...draft, shared: { ...draft.shared, visibleToCustomer: visible }, lines: draft.lines.map((l) => ({ ...l, visible })) };
}

/**
 * Mileage as typed → km, or null when empty or invalid. The same rule as the
 * server's mileageOrNull (form-input.ts): plain digits, or thousands
 * separators in groups of three, one kind only ("135 000", "135.000",
 * "135,000", no-break spaces too).
 */
export function mileageKm(raw: string, unit: "km" | "mi" = "km"): number | null {
  const v = raw.trim().replace(/[  ]/g, " ");
  let n: number | null = null;
  if (/^\d+$/.test(v)) n = Number(v);
  else if (/^\d{1,3}([., ]\d{3})+$/.test(v) && new Set(v.match(/[., ]/g)).size === 1) n = Number(v.replace(/[., ]/g, ""));
  return n == null ? null : toKm(n, unit);
}

/** A due km typed by hand: the same thousands-separator rule as batch-input.ts (mileageOrNull). */
function typedDueKm(raw: string): number | null {
  return mileageKm(raw, "km");
}

/**
 * When the pozycja is due again, as it will be saved: typed by hand, or from
 * the car's effective interval counted from the work day (nextDueFor, as on the server).
 */
export function previewDue(
  line: Pick<BatchLine, "due">,
  action: CatalogAction | null | undefined,
  at: { day: string; mileageInKm: number | null },
): { date: string | null; km: number | null } {
  if (line.due) return { date: line.due.date || null, km: typedDueKm(line.due.km) };
  const d = nextDueFor({ performedDay: at.day, mileageInKm: at.mileageInKm }, action);
  return { date: d.nextDueDate, km: d.nextDueKm };
}

/** The gross of one line as typed (labour: the amount, else hours × rate), with the shared VAT. */
export function lineGross(line: Pick<BatchLine, "labourNet" | "labourHours" | "partsNet">, vatRate: string, labourRateGrosze: number | null): number {
  const explicit = parseMoneyInput(line.labourNet);
  const hours = Number(line.labourHours.replace(",", "."));
  const labour = explicit ?? (labourRateGrosze != null && Number.isFinite(hours) && hours > 0 ? Math.round(hours * labourRateGrosze) : 0);
  const parts = parseMoneyInput(line.partsNet) ?? 0;
  const vat = Number(vatRate.replace(",", ".")) || 0;
  return grossOf(labour + parts, vat);
}

export function batchGross(lines: BatchLine[], vatRate: string, labourRateGrosze: number | null): number {
  return lines.reduce((sum, l) => sum + lineGross(l, vatRate, labourRateGrosze), 0);
}

/** One line as posted in the hidden `lines` field (parsed again on the server). */
export type PostedLine = Omit<BatchLine, "uid">;

export function serializeLines(lines: BatchLine[]): string {
  return JSON.stringify(lines.map(({ uid: _uid, ...rest }) => rest satisfies PostedLine));
}

/**
 * Field errors from the server ("lines.2.name") → per line uid, by the order
 * the lines had when they were sent (a line removed since doesn't shift them).
 */
export function lineErrors(fieldErrors: Record<string, string> | undefined, sentUids: string[]): Map<string, Record<string, string>> {
  const out = new Map<string, Record<string, string>>();
  for (const [key, message] of Object.entries(fieldErrors ?? {})) {
    const m = /^lines\.(\d+)\.(\w+)$/.exec(key);
    const uid = m ? sentUids[Number(m[1])] : undefined;
    if (!m || !uid) continue;
    out.set(uid, { ...out.get(uid), [m[2]]: message });
  }
  return out;
}

// ------------------------------------------------------------------ drafts

/** Under the item-draft prefix, so purgeOldDrafts clears them too. */
export const batchDraftKey = (visitId: string) => `${DRAFT_PREFIX}${visitId}-batch`;
export const backfillDraftKey = (vehicleId: string) => `${DRAFT_PREFIX}backfill-${vehicleId}`;

/**
 * What every way into a zlecenie's batch form shares ("Dodaj pozycje" and
 * each quick-add chip): its values without the ?akcja line. The draft is
 * stored against this, so all entries to one zlecenie share one draft.
 */
export function batchBase(initial: BatchDraft): BatchDraft {
  return initial.lines.length === 0 ? initial : { ...initial, lines: [] };
}

/** A draft restored through a quick-add chip: the chip's pozycja is ticked in when the draft lacks it. */
export function withPreselected(draft: BatchDraft, initial: BatchDraft): BatchDraft {
  return initial.lines.reduce(
    (d, line) => (d.lines.some((l) => l.serviceActionId === line.serviceActionId) ? d : { ...d, lines: [...d.lines, { ...line, visible: d.shared.visibleToCustomer }] }),
    draft,
  );
}

/**
 * Whether a stored batch draft comes back: it started from the same values
 * (`base`, default `initial`), holds something new over what this entry shows
 * (`merge`: what the entry adds to it, e.g. withPreselected), and — when its
 * save was sent — nothing it would have added is there now (`current`: the
 * ids the record has now, e.g. the zlecenie's pozycje or the car's historic
 * entries; `names`: their names).
 */
export function restorableBatch<T>(
  stored: StoredDraft<T>,
  form: { initial: T; base?: T; merge?: (draft: T) => T; current: { id: string; name: string }[]; names: (draft: T) => string[] },
): boolean {
  const shown = form.merge ? form.merge(stored.draft) : stored.draft;
  if (!sameValues(stored.base, form.base ?? form.initial) || sameValues(shown, form.initial)) return false;
  const known = stored.submitted?.known;
  if (known) {
    const added = form.current.filter((c) => !known.includes(c.id));
    const names = new Set(form.names(stored.draft).map((n) => n.trim()));
    // A pozycja (or entry) it would have saved is there: the save went through after all.
    if (added.some((c) => names.size === 0 || names.has(c.name.trim()))) return false;
  }
  return true;
}
