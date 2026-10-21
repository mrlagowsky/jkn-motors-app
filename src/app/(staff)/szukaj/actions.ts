"use server";

import { requireStaff } from "@/server/auth/next";
import { findPossibleDuplicates, searchCustomers, type SearchResult } from "@/server/search/service";

export async function searchAction(q: string): Promise<SearchResult[]> {
  const actor = await requireStaff();
  return searchCustomers(actor, String(q ?? "").slice(0, 100));
}

export async function duplicatesAction(input: { phone?: string; email?: string; vin?: string }): Promise<SearchResult[]> {
  const actor = await requireStaff();
  return findPossibleDuplicates(actor, {
    phone: input.phone?.slice(0, 40),
    email: input.email?.slice(0, 254),
    vin: input.vin?.slice(0, 30),
  });
}
