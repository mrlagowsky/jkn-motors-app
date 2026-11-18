/**
 * Visit statuses, client-safe: the keys of docs/spec/data/order-statuses.json,
 * the same as the visit_status enum and the status machine in
 * src/server/visits/rules.ts (a unit test keeps all three equal). Maps below
 * are Record<VisitStatus, …>, so a new status doesn't compile until it has
 * a label and a tone.
 */
export const VISIT_STATUSES = [
  "requested",
  "scheduled",
  "checked_in",
  "diagnosing",
  "quote_pending",
  "waiting_parts",
  "in_progress",
  "quality_check",
  "ready",
  "delivered",
  "on_hold",
  "cancelled",
] as const;

export type VisitStatus = (typeof VISIT_STATUSES)[number];

/**
 * Visit status labels for messages sent outside the UI (SMS, e-mail, push),
 * where next-intl isn't available. Must match messages/pl.json "statuses"
 * and docs/spec/data/order-statuses.json (checked by a unit test).
 */
export const STATUS_LABELS_PL: Record<VisitStatus, string> = {
  requested: "Zapytanie wysłane",
  scheduled: "Termin potwierdzony",
  checked_in: "Auto przyjęte",
  diagnosing: "Diagnoza w toku",
  quote_pending: "Wycena czeka na Twoją decyzję",
  waiting_parts: "Czekamy na części",
  in_progress: "Naprawa w toku",
  quality_check: "Kontrola jakości",
  ready: "Gotowe do odbioru",
  delivered: "Wydane",
  on_hold: "Wstrzymane",
  cancelled: "Anulowane",
};

/** Colours of the status chip (src/components/ui/status.tsx). */
export const STATUS_TONE: Record<VisitStatus, string> = {
  requested: "border-line",
  scheduled: "border-line",
  checked_in: "border-info/60 text-info",
  diagnosing: "border-info/60 text-info",
  quote_pending: "border-line",
  in_progress: "border-warning/60 text-warning",
  waiting_parts: "border-warning/60 text-warning",
  on_hold: "border-muted text-muted",
  quality_check: "border-info/60 text-info",
  ready: "border-success/70 text-success",
  delivered: "border-line text-muted",
  cancelled: "border-line text-muted line-through",
};

/**
 * The customer's status timeline in order (spec §8), as TIMELINE in
 * src/server/visits/rules.ts; quote_pending shows only on visits that had a quote.
 */
export const CUSTOMER_TIMELINE = [
  "checked_in",
  "diagnosing",
  "quote_pending",
  "in_progress",
  "quality_check",
  "ready",
  "delivered",
] as const satisfies readonly VisitStatus[];
