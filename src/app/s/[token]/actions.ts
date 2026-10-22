"use server";

import { getTranslations } from "next-intl/server";
import { optOutByToken } from "@/server/campaigns/optout";
import { DomainError } from "@/server/errors";
import { rsvp } from "@/server/events/service";
import { findShortLink } from "@/server/notify/short-links";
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
