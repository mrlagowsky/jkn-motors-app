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
  | "too_late_to_change";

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
