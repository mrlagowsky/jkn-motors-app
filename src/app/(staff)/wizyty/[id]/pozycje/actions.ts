"use server";

import { redirect, RedirectType } from "next/navigation";
import { dynamicRoute, requireStaff } from "@/server/auth/next";
import { decimalOrNull, mileageOrNull, moneyOrNull } from "@/server/form-input";
import { addItem, addItems, ITEM_KINDS, updateItem, type ItemInput, type ItemKind } from "@/server/visits/items";
import { readBatchLines, readBatchVat } from "./batch-input";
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
  const nextDueKm = mileageOrNull(str(form, "nextDueKm"));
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
    // Price range (owner 15.12.2026): the gross top, and whether the price is an estimate.
    grossMaxGrosze: num(moneyOrNull(str(form, "grossMax")), "grossMax"),
    priceEstimated: bool(form, "priceEstimated"),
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

/** "Dodaj pozycje": several at once, with one shared performer, date, VAT, visibility and R2 choice. */
export async function saveItemsAction(_prev: FormState, form: FormData): Promise<FormState> {
  const actor = await requireStaff();
  const visitId = str(form, "visitId");
  try {
    const lines = readBatchLines(form);
    const method = str(form, "extraMethod");
    await addItems(actor, visitId, {
      batchId: str(form, "batchId") || null,
      shared: {
        // Always explicit: empty = nobody yet (proposed work) or unknown, never the person typing.
        performedBy: str(form, "performedBy") || null,
        // Empty: today. Not sent for a historic entry (the domain ignores it there anyway).
        performedAt: str(form, "performedAt") || null,
        vatRate: readBatchVat(form),
        extraApproval: method ? { method, at: str(form, "extraAt") || null, note: str(form, "extraNote") || null } : null,
      },
      lines,
    });
  } catch (err) {
    return formError(err);
  }
  redirect(dynamicRoute(`/wizyty/${visitId}?tab=pozycje`), RedirectType.replace);
}
