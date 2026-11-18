"use server";

import { redirect, RedirectType } from "next/navigation";
import { dynamicRoute, requireStaff } from "@/server/auth/next";
import { decimalOrNull, intOrNull, moneyOrNull } from "@/server/form-input";
import { addItem, ITEM_KINDS, updateItem, type ItemInput, type ItemKind } from "@/server/visits/items";
import { validationError, type FieldIssue } from "@/server/errors";
import { bool, formError, str, type FormState } from "@/server/actions";

function readItem(form: FormData): ItemInput {
  const issues: FieldIssue[] = [];
  const num = <T extends number | null>(v: T, field: string): T => {
    if (v != null && Number.isNaN(v)) issues.push({ field, code: "invalid_amount" });
    return v;
  };
  const names = form.getAll("part_name").map(String);
  const brands = form.getAll("part_brand").map(String);
  const nos = form.getAll("part_no").map(String);
  const qtys = form.getAll("part_qty").map(String);
  const parts = names
    .map((name, i) => ({ name, brand: brands[i] || null, partNo: nos[i] || null, qty: Number((qtys[i] || "1").replace(",", ".")) }))
    .filter((p) => p.name.trim());
  const kind = str(form, "kind") as ItemKind;
  const nextDueKm = intOrNull(str(form, "nextDueKm"));
  const input: ItemInput = {
    serviceActionId: str(form, "serviceActionId") || null,
    name: str(form, "name"),
    kind: ITEM_KINDS.includes(kind) ? kind : "other",
    component: str(form, "component") || null,
    description: str(form, "description") || null,
    parts,
    labourHours: num(decimalOrNull(str(form, "labourHours")), "labourHours"),
    labourNetGrosze: num(moneyOrNull(str(form, "labourNet")), "labourNetGrosze"),
    partsNetGrosze: num(moneyOrNull(str(form, "partsNet")), "partsNetGrosze"),
    vatRate: num(decimalOrNull(str(form, "vatRate")), "vatRate"),
    // Always explicit: an empty choice means nobody yet (proposed work) or unknown (a past record),
    // never the employee typing it in (what the domain assumes when it is left out).
    performedBy: str(form, "performedBy") || null,
    // Empty: the visit's own date on a past record, else today.
    performedAt: str(form, "performedAt") || null,
    torqueConfirmed: bool(form, "torqueConfirmed"),
    extraApproval: str(form, "extraMethod") ? { method: str(form, "extraMethod"), at: str(form, "extraAt") || null, note: str(form, "extraNote") || null } : null,
    // The form always sends explicit values (pre-filled from the catalogue, editable or cleared).
    nextDueDate: str(form, "nextDueDate") || null,
    nextDueKm: num(nextDueKm, "nextDueKm"),
    visibleToCustomer: bool(form, "visibleToCustomer"),
    resolvesRecommendationId: str(form, "resolvesRecommendationId") || null,
    editReason: str(form, "editReason") || null,
  };
  if (issues.length) throw validationError(issues);
  return input;
}

export async function saveItemAction(_prev: FormState, form: FormData): Promise<FormState> {
  const actor = await requireStaff();
  const visitId = str(form, "visitId");
  const itemId = str(form, "itemId");
  try {
    const input = readItem(form);
    if (itemId) await updateItem(actor, itemId, input);
    else await addItem(actor, visitId, input);
  } catch (err) {
    return formError(err);
  }
  // Replace: "back" after saving never reopens the form (its kept draft would look unsaved).
  redirect(dynamicRoute(`/wizyty/${visitId}?tab=pozycje`), RedirectType.replace);
}
