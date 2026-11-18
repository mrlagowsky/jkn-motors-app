/**
 * Visit status machine and workshop rules R1–R8 (package SPEC.md §5.2, build
 * spec §4). Pure functions: the service loads the facts, these decide.
 */
import type { DomainErrorCode } from "../errors";

export type VisitStatus =
  | "requested"
  | "scheduled"
  | "checked_in"
  | "diagnosing"
  | "quote_pending"
  | "waiting_parts"
  | "in_progress"
  | "quality_check"
  | "ready"
  | "delivered"
  | "on_hold"
  | "cancelled";

/**
 * checked_in → diagnosing → (quote_pending) → in_progress (⇄ waiting_parts,
 * on_hold) → quality_check → ready → delivered, plus cancelled. A simple job
 * (e.g. an oil change) may skip diagnosing. quote_pending (phase 3) is
 * entered only by sending a quote; the customer's acceptance moves it on.
 * Bookings live in their own table, so requested / scheduled stay unused.
 */
export const TRANSITIONS: Record<VisitStatus, VisitStatus[]> = {
  requested: [],
  scheduled: [],
  checked_in: ["diagnosing", "quote_pending", "in_progress", "on_hold", "cancelled"],
  diagnosing: ["quote_pending", "in_progress", "waiting_parts", "on_hold", "cancelled"],
  quote_pending: ["in_progress", "diagnosing", "on_hold", "cancelled"],
  in_progress: ["waiting_parts", "on_hold", "quality_check", "cancelled"],
  waiting_parts: ["in_progress", "on_hold", "cancelled"],
  on_hold: ["diagnosing", "quote_pending", "in_progress", "waiting_parts", "cancelled"],
  quality_check: ["in_progress", "ready"],
  ready: ["delivered", "in_progress"],
  delivered: [],
  cancelled: [],
};

/** Reached only through their own flows: the quote, the quality check, the handover. */
export const FLOW_ONLY_STATUSES: VisitStatus[] = ["quote_pending", "ready", "delivered"];

export const ACTIVE_STATUSES: VisitStatus[] = [
  "checked_in",
  "diagnosing",
  "quote_pending",
  "waiting_parts",
  "in_progress",
  "quality_check",
  "ready",
  "on_hold",
];

/** The customer-facing timeline in order (spec §8); quote_pending shows only on visits that had a quote. */
export const TIMELINE: VisitStatus[] = ["checked_in", "diagnosing", "quote_pending", "in_progress", "quality_check", "ready", "delivered"];

/** Hands on the car: R7 protection comes before any of these. */
export const WORK_STATUSES: VisitStatus[] = ["diagnosing", "quote_pending", "in_progress", "waiting_parts", "quality_check"];

/** Where a diagnosis leads; R3 asks for its video (or a written reason) first. */
export const AFTER_DIAGNOSIS: VisitStatus[] = ["in_progress", "waiting_parts", "quote_pending"];

export type TransitionFacts = {
  from: VisitStatus;
  to: VisitStatus;
  /** R7 items required by settings, and the ones ticked at check-in. */
  requiredIntake: string[];
  checkedIntake: string[];
  /** R1. */
  hasScopeApproval: boolean;
  /** R3: the car was in diagnosis — now, or before a stop in "Wstrzymane". */
  diagnosed?: boolean;
  hasDiagnosisVideo: boolean;
  hasNoVideoReason: boolean;
  /** R2: items waiting for the customer's decision on an additional quote. */
  pendingItems?: number;
  /** Set by the flow that owns the target status (the quote service for quote_pending). */
  via?: "quote";
};

/**
 * Returns the rule that blocks the transition, or null when it may happen.
 * R7 and R3 are judged from the facts, not from the status the car leaves,
 * so a detour through "Wstrzymane" (on_hold) can't skip them.
 */
export function transitionBlocker(f: TransitionFacts): DomainErrorCode | null {
  if (!TRANSITIONS[f.from]?.includes(f.to)) return "transition_not_allowed";
  if (f.to === "cancelled") return null;
  if (f.to === "quote_pending" && f.via !== "quote") return "transition_not_allowed";
  // R7: the car is protected (covers, steering-wheel film, gloves) before any work.
  if (WORK_STATUSES.includes(f.to) && !f.requiredIntake.every((i) => f.checkedIntake.includes(i))) {
    return "rule_r7_protection";
  }
  // R3: a diagnosis closes with a video report or a written reason — also before the quote goes out.
  if ((f.from === "diagnosing" || f.diagnosed) && AFTER_DIAGNOSIS.includes(f.to) && !f.hasDiagnosisVideo && !f.hasNoVideoReason) {
    return "rule_r3_diagnosis_video";
  }
  // R1: no repair work without the customer's approval of the scope.
  if (f.to === "in_progress" && !f.hasScopeApproval) return "rule_r1_scope_approval";
  // R2: the quality check waits until the customer has decided on all extra work.
  if (f.to === "quality_check" && (f.pendingItems ?? 0) > 0) return "rule_r2_pending";
  // ready and delivered go through the quality-check and handover flows only.
  if (f.to === "ready" || f.to === "delivered") return "transition_not_allowed";
  return null;
}

/**
 * R4 (owner, 02.11.2026): the final quality check is done by an experienced
 * person — an employee with "quality.check" or an admin — who may also check
 * their own work. An assistant's work is always checked by someone experienced.
 */
export function qualityCheckBlocker(input: { canCheck: boolean }): DomainErrorCode | null {
  return input.canCheck ? null : "rule_r4_not_qualified";
}

/** R2: items added after the scope was approved need their own approval. */
export function needsExtraApproval(input: { scopeApproved: boolean; isBackfill: boolean }): boolean {
  return input.scopeApproved && !input.isBackfill;
}

/** R6: when parts were replaced, handover records that they were shown (or why not). */
export function partsShownBlocker(input: { hasReplacedItems: boolean; partsShown: boolean; notShownReason: string | null }) {
  if (!input.hasReplacedItems) return null;
  return input.partsShown || input.notShownReason?.trim() ? null : ("rule_r6_parts_shown" as const);
}

export function formatVisitNumber(year: number, n: number): string {
  return `JKN-${year}-${String(n).padStart(4, "0")}`;
}
