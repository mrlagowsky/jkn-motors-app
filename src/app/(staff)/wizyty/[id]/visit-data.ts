import type { quotesForStaff } from "@/server/quotes/service";
import type { getVisitForStaff } from "@/server/visits/queries";

/** What the order page loads once and hands to its tab files (overview-tab.tsx, items-tab.tsx, …). */
export type VisitData = Awaited<ReturnType<typeof getVisitForStaff>>;
export type VisitQuoteData = Awaited<ReturnType<typeof quotesForStaff>>;

/** "Imię Nazwisko" of a staff member from the page's name map, "" when unknown. */
export function nameOfFrom(names: VisitData["names"]) {
  return (uid: string | null | undefined) => (uid ? `${names.get(uid)?.firstName ?? ""} ${names.get(uid)?.lastName ?? ""}`.trim() : "");
}

export const STAGE_FOR_STATUS: Record<string, "intake" | "diagnosis" | "in_progress" | "done"> = {
  checked_in: "intake",
  diagnosing: "diagnosis",
  quality_check: "done",
  ready: "done",
};
