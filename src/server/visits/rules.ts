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
 * entered only by sending a quote; the customer's acceptance puts the car
 * back to "checked_in" with the scope approved, and staff start the repair
 * when it is planned (owner 22.12.2026).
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

/**
 * Which optional steps a zlecenie goes through (settings "workflow", owner
 * feedback 15.12.2026: both off for now).
 */
export type Flow = { diagnosis: boolean; qualityCheck: boolean };

/** The full process, as before 15.12.2026 (tests, and the default for callers that don't say). */
export const FULL_FLOW: Flow = { diagnosis: true, qualityCheck: true };

/**
 * The statuses a car may move to under this flow. Without the diagnosis step
 * nothing goes into "Diagnoza w toku" (a car already there can still leave);
 * without the quality check, "Naprawa w toku" (and a car still waiting for a
 * check) moves straight to "ready" ("Prace zakończone").
 */
export function allowedTargets(from: VisitStatus, flow: Flow): VisitStatus[] {
  let targets = TRANSITIONS[from] ?? [];
  if (!flow.diagnosis) targets = targets.filter((s) => s !== "diagnosing");
  if (!flow.qualityCheck) {
    targets = targets.flatMap((s) => (s === "quality_check" ? ["ready" as const] : [s]));
    if (from === "quality_check" && !targets.includes("ready")) targets = [...targets, "ready"];
  }
  return [...new Set(targets)];
}

/** Statuses staff pick from the status buttons: "ready" too when no quality check stands in the way. */
export function pickableTargets(from: VisitStatus, flow: Flow): VisitStatus[] {
  return allowedTargets(from, flow).filter((s) => !FLOW_ONLY_STATUSES.includes(s) || (s === "ready" && !flow.qualityCheck));
}

/** Where a withdrawn initial quote leaves the car: back in diagnosis, or just checked in without that step. */
export const afterWithdrawnQuote = (flow: Flow): VisitStatus => (flow.diagnosis ? "diagnosing" : "checked_in");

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
  /** Optional steps (settings "workflow"); the full process when not given. */
  flow?: Flow;
};

/**
 * Returns the rule that blocks the transition, or null when it may happen.
 * R7 and R3 are judged from the facts, not from the status the car leaves,
 * so a detour through "Wstrzymane" (on_hold) can't skip them.
 */
export function transitionBlocker(f: TransitionFacts): DomainErrorCode | null {
  const flow = f.flow ?? FULL_FLOW;
  if (!allowedTargets(f.from, flow).includes(f.to)) return "transition_not_allowed";
  if (f.to === "cancelled") return null;
  if (f.to === "quote_pending" && f.via !== "quote") return "transition_not_allowed";
  // R7: the car is protected (covers, steering-wheel film, gloves) before any work.
  if (WORK_STATUSES.includes(f.to) && !f.requiredIntake.every((i) => f.checkedIntake.includes(i))) {
    return "rule_r7_protection";
  }
  // R3: a diagnosis closes with a video report or a written reason — also before the quote goes out.
  // Not while the diagnosis step is switched off (a car still in diagnosis then just moves on).
  if (flow.diagnosis && (f.from === "diagnosing" || f.diagnosed) && AFTER_DIAGNOSIS.includes(f.to) && !f.hasDiagnosisVideo && !f.hasNoVideoReason) {
    return "rule_r3_diagnosis_video";
  }
  // R1: no repair work without the customer's approval of the scope.
  if (f.to === "in_progress" && !f.hasScopeApproval) return "rule_r1_scope_approval";
  // R2: finishing (the quality check, or "ready" without it) waits until the customer has decided on all extra work.
  if ((f.to === "quality_check" || f.to === "ready") && (f.pendingItems ?? 0) > 0) return "rule_r2_pending";
  // Without the quality-check step the work is simply finished; otherwise ready goes through the check.
  if (f.to === "ready" && !flow.qualityCheck) return null;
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

/**
 * A closed visit asks for a reason (owner decision 26.11.2026, F1) only to
 * change or delete existing work on a handed-over zlecenie: adding pozycje to
 * any closed zlecenie, and any change to a historic entry, needs none. The
 * audit keeps full before/after values either way.
 */
export function editReasonRequired(input: { locked: boolean; isBackfill: boolean; change: "create" | "update" | "delete" }): boolean {
  return input.locked && !input.isBackfill && input.change !== "create";
}

/** R6: when parts were replaced, handover records that they were shown (or why not). */
export function partsShownBlocker(input: { hasReplacedItems: boolean; partsShown: boolean; notShownReason: string | null }) {
  if (!input.hasReplacedItems) return null;
  return input.partsShown || input.notShownReason?.trim() ? null : ("rule_r6_parts_shown" as const);
}

/**
 * Work-order number "N/YYYY", e.g. "15/2026" (owner feedback 26.11.2026): given at
 * live check-in, consecutive per Europe/Warsaw year, no padding. Historic entries
 * have none. Never sort by this text ("10/2026" < "9/2026"): sort by checkedInAt.
 */
export function formatVisitNumber(year: number, n: number): string {
  return `${n}/${year}`;
}

/**
 * A search query that is an order number: "15/2026", " nr 15 / 2026" → { number: "15/2026" };
 * the pre-1.1 format "JKN-2026-0003", "jkn-2026-3", "jkn20263" → { previous: "JKN-2026-0003" }
 * (matched against visits.previous_number). Anything else → null.
 */
export function parseVisitNumberQuery(raw: string): { number: string } | { previous: string } | null {
  const q = raw.trim().toLowerCase().replace(/\s+/g, " ");
  const current = /^(?:(?:nr|numer|zlecenie)\.?\s*)?0*(\d{1,6}) ?\/ ?(\d{4})$/.exec(q);
  if (current && Number(current[1]) > 0) return { number: formatVisitNumber(Number(current[2]), Number(current[1])) };
  const old = /^jkn[- ]?(\d{4})[- ]?(\d{1,4})$/.exec(q.replace(/^(?:nr|numer)\.?\s*/, ""));
  if (old && Number(old[2]) > 0) return { previous: `JKN-${old[1]}-${old[2].padStart(4, "0")}` };
  return null;
}

// ------------------------------------------------------------ workshop tasks

/** What the workshop view says comes next on a zlecenie (owner feedback 26.11.2026, F13). */
export const NEXT_STEP_KEYS = [
  "protect",
  "start",
  "diagnosisVideo",
  "awaitScope",
  "awaitQuote",
  "startRepair",
  "work",
  "finish",
  "awaitExtra",
  "awaitParts",
  "onHold",
  "doQc",
  "awaitQc",
  "handover",
  "awaitPickup",
] as const;
export type NextStepKey = (typeof NEXT_STEP_KEYS)[number];

export type NextStep = { step: NextStepKey; /** Something this person can do now (vs. waiting for someone else). */ actionable: boolean };

export type TaskFacts = {
  status: VisitStatus;
  /** R7: every required protection item ticked. */
  protected: boolean;
  /** R1. */
  hasScopeApproval: boolean;
  /** R3: the car was in diagnosis (now or before a stop). */
  diagnosed: boolean;
  hasDiagnosisVideo: boolean;
  hasNoVideoReason: boolean;
  /** R2: items waiting for the customer's decision. */
  pendingItems: number;
};

/**
 * The next step for one car, following the same rules the status machine enforces
 * (R7 → R3 → R1 → R2 → R4 → handover), so the list never suggests a blocked move.
 */
export function nextStepFor(f: TaskFacts, caps: { canQc: boolean; canClose: boolean }, flow: Flow = FULL_FLOW): NextStep {
  const act = (step: NextStepKey): NextStep => ({ step, actionable: true });
  const wait = (step: NextStepKey): NextStep => ({ step, actionable: false });
  // Without the diagnosis step the repair is next once the car is protected and the customer agreed (R1).
  const toRepair = () => (!f.protected ? act("protect") : f.hasScopeApproval ? act("startRepair") : act("awaitScope"));
  switch (f.status) {
    case "quote_pending":
      return wait("awaitQuote");
    case "waiting_parts":
      return wait("awaitParts");
    case "on_hold":
      return wait("onHold");
    case "quality_check":
      if (!flow.qualityCheck) return f.pendingItems > 0 ? wait("awaitExtra") : act("finish");
      return caps.canQc ? act("doQc") : wait("awaitQc");
    case "ready":
      return caps.canClose ? act("handover") : wait("awaitPickup");
    case "checked_in":
      // An accepted quote leaves the car here until the office plans the repair (owner 22.12.2026): that is next.
      if (!flow.diagnosis || f.hasScopeApproval) return toRepair();
      return f.protected ? act("start") : act("protect");
    case "diagnosing":
      if (!flow.diagnosis) return toRepair();
      if (!f.protected) return act("protect");
      if (!f.hasDiagnosisVideo && !f.hasNoVideoReason) return act("diagnosisVideo");
      return f.hasScopeApproval ? act("startRepair") : act("awaitScope");
    case "in_progress":
      if (!f.protected) return act("protect");
      if (f.pendingItems > 0) return wait("awaitExtra");
      return act(flow.qualityCheck ? "work" : "finish");
    default:
      return wait("awaitPickup");
  }
}

/** Work first: cars being repaired, then diagnosed, checked, waiting to start, then the ones waiting on others. */
export const TASK_RANK: Partial<Record<VisitStatus, number>> = {
  in_progress: 0,
  diagnosing: 1,
  quality_check: 2,
  checked_in: 3,
  on_hold: 4,
  waiting_parts: 5,
  quote_pending: 6,
  ready: 7,
};

export type TaskOrderFacts = { status: VisitStatus; eta: string | null; checkedInAt: Date };

/**
 * Task order (r7 decision 7): by status rank (quality_check drops to 6 when I
 * can't do QC), then an overdue ETA first, then ETA ascending (none last),
 * then the earliest check-in. `today` is the Warsaw day "YYYY-MM-DD".
 */
export function compareTasks(a: TaskOrderFacts, b: TaskOrderFacts, ctx: { today: string; canQc: boolean }): number {
  const rank = (t: TaskOrderFacts) => (t.status === "quality_check" && !ctx.canQc ? 6 : (TASK_RANK[t.status] ?? 9));
  const byRank = rank(a) - rank(b);
  if (byRank !== 0) return byRank;
  const overdue = (t: TaskOrderFacts) => (t.eta !== null && t.eta < ctx.today ? 0 : 1);
  const byOverdue = overdue(a) - overdue(b);
  if (byOverdue !== 0) return byOverdue;
  if (a.eta !== b.eta) {
    if (a.eta === null) return 1;
    if (b.eta === null) return -1;
    return a.eta < b.eta ? -1 : 1;
  }
  return a.checkedInAt.getTime() - b.checkedInAt.getTime();
}
