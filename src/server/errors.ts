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
  | "rate_limited";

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
