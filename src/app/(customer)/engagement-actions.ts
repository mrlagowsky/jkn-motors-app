"use server";

import { getTranslations } from "next-intl/server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { auditContext } from "@/server/authz/actor";
import { dynamicRoute, requireCustomer } from "@/server/auth/next";
import { limitCustomerAction } from "@/server/auth/rate-limit";
import { bookAppointment, cancelAppointment, rescheduleAppointment } from "@/server/booking/service";
import { recordConsents } from "@/server/consents/service";
import { db } from "@/server/db/client";
import { customerProfiles, type NotificationPrefs } from "@/server/db/schema";
import { eq } from "drizzle-orm";
import { rsvp } from "@/server/events/service";
import { CHANNELS, MESSAGE_TYPES } from "@/server/notify/prefs";
import {
  askQuestion,
  createAppointmentRequest,
  reportDoneElsewhere,
  requestDeletion,
  snoozeRecommendation,
  snoozeReminder,
} from "@/server/requests/service";
import { bool, formError, str, type FormState } from "@/server/actions";

const all = (form: FormData, key: string) => form.getAll(key).filter((v): v is string => typeof v === "string");
/** The day and hour fields of the booking picker ("" hour: "jeszcze nie wiem"). */
const arrivalOf = (form: FormData) => (str(form, "day") ? { day: str(form, "day"), time: str(form, "time") || null } : null);

/** "Umów wizytę" as a request (spec §8): services and/or words, up to 3 days with an hour or none. */
export async function bookAction(_prev: FormState, form: FormData): Promise<FormState> {
  const actor = await requireCustomer();
  try {
    const slots = [0, 1, 2].map((i) => ({ date: str(form, `slot${i}`), time: str(form, `time${i}`) || null }));
    await limitCustomerAction(actor, "request", () =>
      createAppointmentRequest(actor, {
        vehicleId: str(form, "vehicleId"),
        services: all(form, "services"),
        what: str(form, "what"),
        reminderId: str(form, "reminderId") || null,
        reminderIds: all(form, "reminderIds"),
        recommendationId: str(form, "recommendationId") || null,
        campaignId: str(form, "campaignId") || null,
        slots: slots.filter((s) => s.date),
        note: str(form, "note") || null,
      }),
    );
  } catch (err) {
    return formError(err);
  }
  redirect("/umow/wyslano");
}

/** "Rezerwuję": the chosen services on a free day and hour (US-C03). */
export async function bookOnlineAction(_prev: FormState, form: FormData): Promise<FormState> {
  const actor = await requireCustomer();
  let id: string;
  try {
    const row = await limitCustomerAction(actor, "booking", () =>
      bookAppointment(actor, {
        vehicleId: str(form, "vehicleId"),
        services: all(form, "services"),
        what: str(form, "what"),
        note: str(form, "note") || null,
        arrival: arrivalOf(form),
        reminderId: str(form, "reminderId") || null,
        reminderIds: all(form, "reminderIds"),
        recommendationId: str(form, "recommendationId") || null,
      }),
    );
    id = row.id;
  } catch (err) {
    return formError(err);
  }
  redirect(dynamicRoute(`/terminy?rezerwacja=${id}`));
}

export async function rescheduleOnlineAction(_prev: FormState, form: FormData): Promise<FormState> {
  const actor = await requireCustomer();
  const id = str(form, "id");
  try {
    await limitCustomerAction(actor, "reschedule", () => rescheduleAppointment(actor, id, { arrival: arrivalOf(form) }));
  } catch (err) {
    return formError(err);
  }
  redirect(dynamicRoute(`/terminy?rezerwacja=${id}`));
}

export async function cancelBookingAction(_prev: FormState, form: FormData): Promise<FormState> {
  const actor = await requireCustomer();
  try {
    await cancelAppointment(actor, str(form, "id"));
    revalidatePath("/terminy");
    const t = await getTranslations("customer.appointments");
    return { ok: true, message: t("cancelledOk") };
  } catch (err) {
    return formError(err);
  }
}

export async function snoozeReminderAction(_prev: FormState, form: FormData): Promise<FormState> {
  const actor = await requireCustomer();
  try {
    await snoozeReminder(actor, str(form, "reminderId"));
    revalidatePath("/terminy");
    const t = await getTranslations("customer.appointments");
    return { ok: true, message: t("snoozed") };
  } catch (err) {
    return formError(err);
  }
}

export async function doneElsewhereAction(_prev: FormState, form: FormData): Promise<FormState> {
  const actor = await requireCustomer();
  try {
    await limitCustomerAction(actor, "request", () => reportDoneElsewhere(actor, str(form, "reminderId"), str(form, "note") || null));
    revalidatePath("/terminy");
    const t = await getTranslations("customer.appointments");
    return { ok: true, message: t("doneReported") };
  } catch (err) {
    return formError(err);
  }
}

/** "Mam pytanie" (spec §8). */
export async function askAction(_prev: FormState, form: FormData): Promise<FormState> {
  const actor = await requireCustomer();
  try {
    await limitCustomerAction(actor, "question", () =>
      askQuestion(actor, { question: str(form, "question"), vehicleId: str(form, "vehicleId") || null }),
    );
    revalidatePath("/wiadomosci");
    const t = await getTranslations("customer.messages");
    return { ok: true, message: t("asked") };
  } catch (err) {
    return formError(err);
  }
}

export async function notNowAction(_prev: FormState, form: FormData): Promise<FormState> {
  const actor = await requireCustomer();
  const vehicleId = str(form, "vehicleId");
  try {
    await snoozeRecommendation(actor, str(form, "recommendationId"));
  } catch (err) {
    return formError(err);
  }
  redirect(dynamicRoute(`/garaz/${vehicleId}`));
}

export async function deletionRequestAction(): Promise<FormState> {
  const actor = await requireCustomer();
  try {
    await requestDeletion(actor);
    const t = await getTranslations("customer.account");
    return { ok: true, message: t("deleteRequested") };
  } catch (err) {
    return formError(err);
  }
}

/** Konto → Powiadomienia (spec §6): channels per message type, plus the push marketing consent. */
export async function savePrefsAction(_prev: FormState, form: FormData): Promise<FormState> {
  const actor = await requireCustomer();
  try {
    const prefs: NotificationPrefs = {};
    for (const type of MESSAGE_TYPES) {
      prefs[type] = Object.fromEntries(CHANNELS.map((c) => [c, bool(form, `${type}_${c}`)]));
    }
    await db.transaction(async (tx) => {
      await tx.update(customerProfiles).set({ notificationPrefs: prefs }).where(eq(customerProfiles.userId, actor.user.id));
      await recordConsents(tx, actor.user.id, { marketing_push: bool(form, "consent_marketing_push") }, { method: "app" }, auditContext(actor));
    });
    revalidatePath("/konto");
    const t = await getTranslations("customer.account");
    return { ok: true, message: t("prefsSaved") };
  } catch (err) {
    return formError(err);
  }
}

/** "Będę" / "Nie dam rady" (spec §7). */
export async function rsvpAction(_prev: FormState, form: FormData): Promise<FormState> {
  const actor = await requireCustomer();
  try {
    const row = await rsvp(auditContext(actor), {
      eventId: str(form, "eventId"),
      customerId: actor.user.id,
      going: str(form, "going") === "1",
      guests: Number(str(form, "guests") || 0),
      vehicleId: str(form, "vehicleId") || null,
    });
    revalidatePath(`/wydarzenia/${str(form, "eventId")}`);
    const t = await getTranslations("events");
    return { ok: true, message: t(`saved_${row.status}`) };
  } catch (err) {
    return formError(err);
  }
}
