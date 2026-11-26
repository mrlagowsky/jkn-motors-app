"use server";

import { getTranslations } from "next-intl/server";
import { optOutByToken } from "@/server/campaigns/optout";
import { getActor } from "@/server/auth/next";
import { DomainError, validationError } from "@/server/errors";
import { rsvp } from "@/server/events/service";
import { mileageOrNull } from "@/server/form-input";
import { findShortLink } from "@/server/notify/short-links";
import { mileageByShortLink, stopMileageRequestsByShortLink } from "@/server/vehicles/mileage-link";
import { formError, str, type FormState } from "@/server/actions";

/** RSVP from the invitation link without signing in (spec §7): the link stands for its customer, for this event only. */
export async function rsvpByTokenAction(_prev: FormState, form: FormData): Promise<FormState> {
  try {
    const link = await findShortLink(str(form, "token"));
    if (!link || link.scope.type !== "event") throw new DomainError("not_found");
    const row = await rsvp(
      { actorId: link.customerId },
      { eventId: link.scope.eventId, customerId: link.customerId, going: str(form, "going") === "1", guests: Number(str(form, "guests") || 0) },
    );
    const t = await getTranslations("events");
    return { ok: true, message: t(`saved_${row.status}`) };
  } catch (err) {
    return formError(err);
  }
}

/** A mileage question's link (F8): the mileage of one car in its scope, without signing in. */
export async function mileageByTokenAction(_prev: FormState, form: FormData): Promise<FormState> {
  try {
    const value = mileageOrNull(str(form, "mileage"));
    if (value == null || Number.isNaN(value)) throw validationError([{ field: "mileage", code: "invalid_mileage" }]);
    const actor = await getActor();
    await mileageByShortLink(
      str(form, "token"),
      { vehicleId: str(form, "vehicleId"), value, unit: str(form, "unit") === "mi" ? "mi" : "km" },
      actor ? { id: actor.user.id, role: actor.user.role } : null,
    );
    const t = await getTranslations("mileageRequest");
    return { ok: true, message: t("saved") };
  } catch (err) {
    return formError(err);
  }
}

/** "Nie pytaj mnie więcej" on a mileage question's link: one tap, every channel. */
export async function stopMileageByTokenAction(_prev: FormState, form: FormData): Promise<FormState> {
  try {
    const actor = await getActor();
    await stopMileageRequestsByShortLink(str(form, "token"), actor ? { id: actor.user.id, role: actor.user.role } : null);
    const t = await getTranslations("mileageRequest");
    return { ok: true, message: t("stopped") };
  } catch (err) {
    return formError(err);
  }
}

/** "Wypisz mnie" (spec §7): one tap, takes effect at once. */
export async function optOutAction(_prev: FormState, form: FormData): Promise<FormState> {
  try {
    const { channel } = await optOutByToken(str(form, "token"));
    const t = await getTranslations("optOut");
    return { ok: true, message: t(`done_${channel}`) };
  } catch (err) {
    return formError(err);
  }
}
