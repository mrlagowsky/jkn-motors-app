"use server";

import { getTranslations } from "next-intl/server";
import { redirect } from "next/navigation";
import type { DayPart } from "@/lib/booking";
import { dynamicRoute, requireStaff } from "@/server/auth/next";
import {
  addClosure,
  bookAppointment,
  cancelAppointment,
  markNoShow,
  moveToBay,
  removeClosure,
  rescheduleAppointment,
} from "@/server/booking/service";
import { formError, str, type FormState } from "@/server/actions";

const part = (v: string): DayPart => (v === "afternoon" ? "afternoon" : "morning");
const slotOf = (form: FormData) => (str(form, "day") ? { day: str(form, "day"), part: part(str(form, "part")) } : null);

async function run(fn: () => Promise<unknown>, message?: string): Promise<FormState> {
  try {
    await fn();
    return { ok: true, message };
  } catch (err) {
    return formError(err);
  }
}

/** A booking made by staff from the car's page (US-S01). */
export async function staffBookAction(_prev: FormState, form: FormData): Promise<FormState> {
  const actor = await requireStaff();
  let id: string;
  try {
    const row = await bookAppointment(actor, {
      vehicleId: str(form, "vehicleId"),
      categoryId: str(form, "categoryId"),
      what: str(form, "what"),
      note: str(form, "note") || null,
      slot: slotOf(form),
      bay: str(form, "bay") || "auto",
    });
    id = row.id;
  } catch (err) {
    return formError(err);
  }
  redirect(dynamicRoute(`/terminarz/${id}`));
}

export async function staffRescheduleAction(_prev: FormState, form: FormData): Promise<FormState> {
  const actor = await requireStaff();
  const t = await getTranslations("booking");
  return run(() => rescheduleAppointment(actor, str(form, "id"), { slot: slotOf(form), bay: str(form, "bay") || "auto" }), t("rescheduled"));
}

export async function moveBayAction(_prev: FormState, form: FormData): Promise<FormState> {
  const actor = await requireStaff();
  const t = await getTranslations("booking");
  return run(() => moveToBay(actor, str(form, "id"), str(form, "bay")), t("moved"));
}

export async function staffCancelAction(_prev: FormState, form: FormData): Promise<FormState> {
  const actor = await requireStaff();
  const t = await getTranslations("booking");
  return run(() => cancelAppointment(actor, str(form, "id"), str(form, "reason") || null), t("cancelledOk"));
}

export async function noShowAction(_prev: FormState, form: FormData): Promise<FormState> {
  const actor = await requireStaff();
  return run(() => markNoShow(actor, str(form, "id")));
}

export async function addClosureAction(_prev: FormState, form: FormData): Promise<FormState> {
  const actor = await requireStaff();
  const t = await getTranslations("booking");
  try {
    const p = str(form, "part");
    const { clashing } = await addClosure(actor, {
      bayId: str(form, "bayId") || null,
      fromDay: str(form, "fromDay"),
      toDay: str(form, "toDay") || str(form, "fromDay"),
      part: p === "morning" || p === "afternoon" ? p : null,
      reason: str(form, "reason") || null,
    });
    return { ok: true, message: clashing ? t("closedClashing", { n: clashing }) : t("closedOk") };
  } catch (err) {
    return formError(err);
  }
}

export async function removeClosureAction(_prev: FormState, form: FormData): Promise<FormState> {
  const actor = await requireStaff();
  return run(() => removeClosure(actor, str(form, "id")));
}
