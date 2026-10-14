/**
 * Per-employee capabilities (build spec §2). Admins implicitly hold all of them.
 * Customers hold none: their access is scoped by ownership instead.
 */
export const CAPABILITIES = [
  "customers.create",
  "customers.vip",
  "costs.view",
  "costs.edit",
  "sms.send",
  "records.close",
  "records.edit_closed",
] as const;

export type Capability = (typeof CAPABILITIES)[number];

/** [PROPOZYCJA] default set for a new employee. */
export const DEFAULT_EMPLOYEE_CAPABILITIES: Capability[] = [
  "customers.create",
  "customers.vip",
  "costs.view",
  "costs.edit",
  "sms.send",
  "records.close",
];

/** [PROPOZYCJA] assistants and the video operator: default set, costs hidden. */
export const NO_COSTS_CAPABILITIES: Capability[] = DEFAULT_EMPLOYEE_CAPABILITIES.filter(
  (c) => c !== "costs.view" && c !== "costs.edit",
);

export function isCapability(value: string): value is Capability {
  return (CAPABILITIES as readonly string[]).includes(value);
}

export type Role = "customer" | "employee" | "admin";

export function hasCapability(
  user: { role: Role; capabilities: readonly string[] },
  cap: Capability,
): boolean {
  if (user.role === "admin") return true;
  if (user.role !== "employee") return false;
  return user.capabilities.includes(cap);
}

/** Costs edit implies view; keep the stored set consistent. */
export function normalizeCapabilities(caps: readonly string[]): Capability[] {
  const set = new Set(caps.filter(isCapability));
  if (set.has("costs.edit")) set.add("costs.view");
  return CAPABILITIES.filter((c) => set.has(c));
}
