"use server";

import { getTranslations } from "next-intl/server";
import { redirect } from "next/navigation";
import { dynamicRoute, requireOfficeView, requireStaff } from "@/server/auth/next";
import { intOrNull } from "@/server/form-input";
import {
  addClosure,
  attachBookingToVisit,
  bookAppointment,
  cancelAppointment,
  markNoShow,
  moveToBay,
  removeClosure,
  rescheduleAppointment,
} from "@/server/booking/service";
import { bookDateForCustomer } from "@/server/requests/service";
import { formError, str, type FormState } from "@/server/actions";

/** The day and hour fields ("" hour: the customer comes some time during opening hours). */
const arrivalOf = (form: FormData) => (str(form, "day") ? { day: str(form, "day"), time: str(form, "time") || null } : null);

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
      services: form.getAll("services").filter((v): v is string => typeof v === "string"),
      what: str(form, "what"),
      note: str(form, "note") || null,
      arrival: arrivalOf(form),
      bay: str(form, "bay") || "auto",
      // "": as long as the services take.
      halfDays: intOrNull(str(form, "halfDays")),
    });
    id = row.id;
  } catch (err) {
    return formError(err);
  }
  redirect(dynamicRoute(`/terminarz/${id}`));
}

/**
 * A date for a customer who called, while the Terminarz with bays is off
 * (owner 22.12.2026): confirmed at once; the request's page moves or cancels it.
 */
export async function staffBookDateAction(_prev: FormState, form: FormData): Promise<FormState> {
  const actor = await requireOfficeView();
  let id: string;
  try {
    const row = await bookDateForCustomer(actor, {
      vehicleId: str(form, "vehicleId"),
      services: form.getAll("services").filter((v): v is string => typeof v === "string"),
      what: str(form, "what"),
      note: str(form, "note") || null,
      day: str(form, "day"),
      time: str(form, "time"),
    });
    id = row.id;
  } catch (err) {
    return formError(err);
  }
  redirect(dynamicRoute(`/do-kontaktu/prosby/${id}?umowiono=1`));
}

export async function staffRescheduleAction(_prev: FormState, form: FormData): Promise<FormState> {
  const actor = await requireStaff();
  const t = await getTranslations("booking");
  return run(() => rescheduleAppointment(actor, str(form, "id"), { arrival: arrivalOf(form), bay: str(form, "bay") || "auto" }), t("rescheduled"));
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

/** "Połącz ze zleceniem": the booking's car is already in (checked in without the booking). */
export async function linkBookingAction(_prev: FormState, form: FormData): Promise<FormState> {
  const actor = await requireStaff();
  const t = await getTranslations("booking");
  return run(() => attachBookingToVisit(actor, str(form, "id")), t("linked"));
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
