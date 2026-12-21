"use server";

import { getTranslations } from "next-intl/server";
import { revalidatePath } from "next/cache";
import { requireOfficeView } from "@/server/auth/next";
import {
  answerQuestion,
  assignCallRow,
  attachRequestToActiveVisit,
  assignRequest,
  cancelConfirmedDate,
  closeRequest,
  confirmAppointment,
  dismissReminder,
  logContact,
  markMessageHandled,
  snoozeReminder,
  type ContactOutcome,
} from "@/server/requests/service";
import { bool, formError, str, type FormState } from "@/server/actions";

async function done(key: string): Promise<FormState> {
  revalidatePath("/do-kontaktu");
  const t = await getTranslations("staff.toContact");
  return { ok: true, message: t(key) };
}

export async function logContactAction(_prev: FormState, form: FormData): Promise<FormState> {
  const actor = await requireOfficeView();
  try {
    const outcome = str(form, "outcome") as ContactOutcome;
    const callbackOn = str(form, "callbackOn") || null;
    await logContact(actor, {
      customerId: str(form, "customerId"),
      reminderId: str(form, "reminderId") || null,
      recommendationId: str(form, "recommendationId") || null,
      outcome,
      note: str(form, "note") || null,
      callbackOn,
    });
    // Say where the row went, so it doesn't look lost (owner 15.12.2026).
    if (callbackOn && (outcome === "call_back" || outcome === "no_answer")) {
      revalidatePath("/do-kontaktu");
      const t = await getTranslations("staff.toContact");
      return { ok: true, message: t("loggedCallback", { date: callbackOn.split("-").reverse().join(".") }) };
    }
    return done("logged");
  } catch (err) {
    return formError(err);
  }
}

export async function assignAction(_prev: FormState, form: FormData): Promise<FormState> {
  const actor = await requireOfficeView();
  try {
    const kind = str(form, "kind");
    const employeeId = str(form, "employeeId") || null;
    if (kind === "request") await assignRequest(actor, str(form, "id"), employeeId);
    else await assignCallRow(actor, kind === "recommendation" ? "recommendation" : "reminder", str(form, "id"), employeeId);
    return done("assigned");
  } catch (err) {
    return formError(err);
  }
}

export async function snoozeAction(_prev: FormState, form: FormData): Promise<FormState> {
  const actor = await requireOfficeView();
  try {
    await snoozeReminder(actor, str(form, "reminderId"));
    return done("snoozed");
  } catch (err) {
    return formError(err);
  }
}

export async function dismissAction(_prev: FormState, form: FormData): Promise<FormState> {
  const actor = await requireOfficeView();
  try {
    await dismissReminder(actor, str(form, "reminderId"), str(form, "reason"));
    return done("dismissed");
  } catch (err) {
    return formError(err);
  }
}

export async function handledAction(_prev: FormState, form: FormData): Promise<FormState> {
  const actor = await requireOfficeView();
  try {
    await markMessageHandled(actor, str(form, "messageId"));
    return done("handled");
  } catch (err) {
    return formError(err);
  }
}

/** Confirm a date, or move one already confirmed ("Przesuń termin"). */
export async function confirmAction(_prev: FormState, form: FormData): Promise<FormState> {
  const actor = await requireOfficeView();
  try {
    const result = await confirmAppointment(actor, str(form, "id"), { day: str(form, "day"), time: str(form, "time") });
    return done(result === "moved" ? "moved" : result === "unchanged" ? "unchanged" : "confirmed");
  } catch (err) {
    return formError(err);
  }
}

export async function cancelDateAction(_prev: FormState, form: FormData): Promise<FormState> {
  const actor = await requireOfficeView();
  try {
    await cancelConfirmedDate(actor, str(form, "id"), { reason: str(form, "reason") || null, notify: bool(form, "notify") });
    return done("dateCancelled");
  } catch (err) {
    return formError(err);
  }
}

/** "Połącz ze zleceniem": the car of a confirmed date is already in (checked in without the date). */
export async function linkRequestAction(_prev: FormState, form: FormData): Promise<FormState> {
  const actor = await requireOfficeView();
  try {
    await attachRequestToActiveVisit(actor, str(form, "id"));
    revalidatePath("/warsztat");
    return done("linked");
  } catch (err) {
    return formError(err);
  }
}

export async function answerAction(_prev: FormState, form: FormData): Promise<FormState> {
  const actor = await requireOfficeView();
  try {
    await answerQuestion(actor, str(form, "id"), str(form, "answer"));
    return done("answered");
  } catch (err) {
    return formError(err);
  }
}

export async function closeRequestAction(_prev: FormState, form: FormData): Promise<FormState> {
  const actor = await requireOfficeView();
  try {
    await closeRequest(actor, str(form, "id"), str(form, "outcome"));
    return done("closed");
  } catch (err) {
    return formError(err);
  }
}
