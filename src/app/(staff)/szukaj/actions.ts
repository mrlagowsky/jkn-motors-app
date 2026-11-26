"use server";

import { requireStaff } from "@/server/auth/next";
import { findPossibleDuplicates, searchCustomers, searchVehicles, type SearchResult, type VehicleSearchRow } from "@/server/search/service";
import { findVisitByNumber } from "@/server/visits/queries";

export type OrderHit = Awaited<ReturnType<typeof findVisitByNumber>>;

/** Office search over customers and their cars (forbidden in the workshop view: the service checks). */
export async function searchAction(q: string): Promise<SearchResult[]> {
  const actor = await requireStaff();
  return searchCustomers(actor, String(q ?? "").slice(0, 100));
}

/** "15/2026" (or an old JKN number) typed into a staff search: that zlecenie, or null. */
export async function findOrderAction(q: string): Promise<OrderHit> {
  const actor = await requireStaff();
  return findVisitByNumber(actor, String(q ?? "").slice(0, 80));
}

/** Car search (plate, VIN, make, model) plus an order-number hit — never customer fields. */
export async function searchVehiclesAction(q: string): Promise<{ order: OrderHit; vehicles: VehicleSearchRow[] }> {
  const actor = await requireStaff();
  const value = String(q ?? "").slice(0, 100);
  const [order, vehicles] = await Promise.all([findVisitByNumber(actor, value), searchVehicles(actor, value)]);
  return { order, vehicles };
}

export async function duplicatesAction(input: { phone?: string; email?: string; vin?: string }): Promise<SearchResult[]> {
  const actor = await requireStaff();
  return findPossibleDuplicates(actor, {
    phone: input.phone?.slice(0, 40),
    email: input.email?.slice(0, 254),
    vin: input.vin?.slice(0, 30),
  });
}
