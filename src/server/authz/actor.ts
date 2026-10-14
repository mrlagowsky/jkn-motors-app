import type { AuditContext } from "../audit/log";
import type { SessionUser } from "../auth/sessions";
import { addMinutes, now } from "../clock";
import { DomainError } from "../errors";
import { hasCapability, type Capability } from "./capabilities";

/**
 * The signed-in person performing an action, plus request metadata for the
 * audit log. Domain services take an Actor and check permissions themselves:
 * hiding a button in the UI is never the only protection (spec §2).
 */
export type Actor = {
  user: SessionUser;
  sessionId: string;
  mfaAt: Date | null;
  ip: string | null;
  userAgent: string | null;
};

export function auditContext(actor: Actor): AuditContext {
  return { actorId: actor.user.id, ip: actor.ip, userAgent: actor.userAgent };
}

export function isStaff(actor: Actor) {
  return actor.user.role === "employee" || actor.user.role === "admin";
}

export function assertStaff(actor: Actor) {
  if (!isStaff(actor)) throw new DomainError("forbidden");
}

export function assertAdmin(actor: Actor) {
  if (actor.user.role !== "admin") throw new DomainError("forbidden");
}

export function assertCapability(actor: Actor, cap: Capability) {
  if (!hasCapability(actor.user, cap)) throw new DomainError("forbidden", { capability: cap });
}

/** Sensitive admin actions ask for 2FA again (spec §2). */
export function assertRecentMfa(actor: Actor, withinMinutes: number) {
  if (!actor.mfaAt || addMinutes(actor.mfaAt, withinMinutes) < now()) {
    throw new DomainError("step_up_required");
  }
}
