/**
 * Single source of "now" for server code, so tests can run on a simulated clock
 * (spec §15: reminders are tested with a simulated clock).
 */
let override: (() => Date) | null = null;

export function now(): Date {
  return override ? override() : new Date();
}

/** Test-only: freeze or drive the clock. Pass null to restore the system clock. */
export function setClock(fn: (() => Date) | null) {
  if (process.env.NODE_ENV === "production") throw new Error("setClock is not available in production");
  override = fn;
}

export function addMinutes(d: Date, minutes: number) {
  return new Date(d.getTime() + minutes * 60_000);
}

export function addDays(d: Date, days: number) {
  return new Date(d.getTime() + days * 86_400_000);
}
