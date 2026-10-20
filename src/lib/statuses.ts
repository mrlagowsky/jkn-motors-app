/**
 * Visit status labels for messages sent outside the UI (SMS, e-mail, push),
 * where next-intl isn't available. Must match messages/pl.json "statuses"
 * and docs/spec/data/order-statuses.json (checked by a unit test).
 */
export const STATUS_LABELS_PL: Record<string, string> = {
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
