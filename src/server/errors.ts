/**
 * Expected failures in domain code. `code` maps to a translated message in
 * messages/pl.json under "errors.<code>"; server actions turn these into form
 * errors instead of crashing.
 */
export type DomainErrorCode =
  | "forbidden"
  | "not_found"
  | "validation"
  | "duplicate_phone"
  | "duplicate_email"
  | "last_admin"
  | "step_up_required"
  | "invalid_state"
  | "rate_limited"
  | "vin_registered"
  | "visit_locked"
  | "reason_required"
  | "rule_r1_scope_approval"
  | "rule_r2_extra_approval"
  | "rule_r3_diagnosis_video"
  | "rule_r4_quality_check"
  | "rule_r4_not_qualified"
  | "rule_r5_torque"
  | "rule_r6_parts_shown"
  | "rule_r7_protection"
  | "rule_r8_media_consent"
  | "rule_r8_plates"
  | "transition_not_allowed"
  | "mileage_required"
  | "test_send_required"
  | "no_recipients"
  | "event_full"
  | "rsvp_closed"
  | "rule_r2_pending"
  | "quote_open_locked"
  | "quote_not_open"
  | "quote_expired"
  | "quote_empty"
  | "booking_disabled"
  | "slot_unavailable"
  | "too_late_to_change"
  // Release 1.1.0 (owner feedback 26.11.2026)
  /** The car has no owner ("bez właściciela"): attach it to a customer first. */
  | "vehicle_no_owner"
  /** The VIN belongs to a car in the system without an owner. */
  | "vin_ownerless"
  /** A quote with no amount cannot be sent (0 grosze = "no price"). */
  | "quote_no_price"
  /** Per-car interval: at least km or months. */
  | "interval_required"
  /** Per-car interval: not for seasonal actions. */
  | "interval_seasonal"
  /** Customer mileage below the last recorded reading. */
  | "mileage_below_last"
  /** Adding several pozycje at once: none selected. */
  | "lines_required"
  /** Adding several pozycje at once: over the limit (details.max). */
  | "too_many_lines"
  /** Adding several pozycje at once: the same catalogue action twice. */
  | "duplicate_line"
  /** The same batch (batchId) sent again with other lines, date or mileage: the first send was already saved. */
  | "batch_already_saved";

export class DomainError extends Error {
  constructor(
    public code: DomainErrorCode,
    public details?: Record<string, unknown>,
  ) {
    super(code);
    this.name = "DomainError";
  }
}

export function isDomainError(e: unknown): e is DomainError {
  return e instanceof DomainError;
}

export type FieldIssue = { field: string; code: string };

export function validationError(issues: FieldIssue[]): DomainError {
  return new DomainError("validation", { issues });
}
