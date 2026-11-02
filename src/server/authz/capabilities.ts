/**
 * Per-employee capabilities (build spec §2). Admins implicitly hold all of them.
 * Customers hold none: their access is scoped by ownership instead.
 * The keys and presets live in src/lib/capabilities.ts (shared with the team form).
 */
import { CAPABILITIES, type Capability } from "@/lib/capabilities";

export { CAPABILITIES, DEFAULT_EMPLOYEE_CAPABILITIES, NO_COSTS_CAPABILITIES, type Capability } from "@/lib/capabilities";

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
