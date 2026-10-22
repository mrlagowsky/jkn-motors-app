"use server";

import { getTranslations } from "next-intl/server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { dynamicRoute, requireAdmin } from "@/server/auth/next";
import {
  cancelCampaign,
  createCampaign,
  duplicateCampaign,
  pauseCampaign,
  previewAudience,
  previewEmail,
  resumeCampaign,
  saveCampaignDraft,
  saveSegment,
  scheduleCampaign,
  testSendCampaign,
  type CampaignPatch,
  type CampaignType,
} from "@/server/campaigns/service";
import type { AudienceFilter, CampaignContent } from "@/server/db/schema";
import { isDomainError } from "@/server/errors";
import { parseLocalDateTime, saveEvent, setArrived } from "@/server/events/service";
import { searchCustomers } from "@/server/search/service";
import { bool, formError, str, type FormState } from "@/server/actions";

export async function createCampaignAction(_prev: FormState, form: FormData): Promise<FormState> {
  const actor = await requireAdmin();
  let id: string;
  try {
    ({ id } = await createCampaign(actor, { name: str(form, "name"), type: str(form, "type") as CampaignType }));
  } catch (err) {
    return formError(err);
  }
  redirect(dynamicRoute(`/admin/kampanie/${id}?krok=odbiorcy`));
}

/** Autosave of a draft (spec §7: drafts autosave). */
export async function saveDraftAction(id: string, patch: CampaignPatch): Promise<FormState> {
  const actor = await requireAdmin();
  try {
    await saveCampaignDraft(actor, id, patch);
    return { ok: true };
  } catch (err) {
    return formError(err);
  }
}

/** Step 4 — schedule (spec §7): now, at a time, or every year on a date; daily limit. */
export async function saveScheduleAction(_prev: FormState, form: FormData): Promise<FormState> {
  const actor = await requireAdmin();
  const id = str(form, "id");
  try {
    const mode = str(form, "mode");
    const atLocal = str(form, "at");
    const at = atLocal ? parseLocalDateTime(atLocal) : null;
    await saveCampaignDraft(actor, id, {
      schedule:
        mode === "at"
          ? { mode: "at", at: at?.toISOString() ?? null }
          : mode === "yearly"
            ? { mode: "yearly", monthDay: str(form, "monthDay") || null, time: str(form, "time") || "10:00" }
            : { mode: "now" },
      dailyLimit: Number(str(form, "dailyLimit") || 20),
    });
  } catch (err) {
    return formError(err);
  }
  redirect(dynamicRoute(`/admin/kampanie/${id}?krok=podsumowanie`));
}

export async function audienceCountAction(id: string, filter: AudienceFilter, channels?: ("sms" | "email" | "push")[], deliveryMode?: "one_channel" | "all_channels") {
  const actor = await requireAdmin();
  return previewAudience(actor, id, { filter, channels, deliveryMode });
}

export async function emailPreviewAction(id: string, content: CampaignContent) {
  const actor = await requireAdmin();
  return previewEmail(actor, id, content);
}

export async function customerSearchAction(q: string) {
  const actor = await requireAdmin();
  if (q.trim().length < 2) return [];
  const rows = await searchCustomers(actor, q);
  return rows.slice(0, 8).map((r) => ({ id: r.id, name: `${r.firstName} ${r.lastName}`.trim(), sub: r.phone ?? "" }));
}

export async function saveSegmentAction(name: string, filter: AudienceFilter): Promise<FormState> {
  const actor = await requireAdmin();
  try {
    await saveSegment(actor, name, filter);
    revalidatePath("/admin/kampanie");
    const t = await getTranslations("campaigns");
    return { ok: true, message: t("segmentSaved") };
  } catch (err) {
    return formError(err);
  }
}

export async function testSendAction(_prev: FormState, form: FormData): Promise<FormState> {
  const actor = await requireAdmin();
  try {
    const sent = await testSendCampaign(actor, str(form, "id"));
    revalidatePath(`/admin/kampanie/${str(form, "id")}`);
    const t = await getTranslations("campaigns");
    return { ok: true, message: t("testSent", { channels: sent.map((c) => t(`channel_${c}`)).join(", ") }) };
  } catch (err) {
    return formError(err);
  }
}

/** "Wyślij": 2FA again (spec §7 step 5). */
export async function scheduleAction(_prev: FormState, form: FormData): Promise<FormState> {
  const actor = await requireAdmin();
  const id = str(form, "id");
  try {
    await scheduleCampaign(actor, id);
  } catch (err) {
    if (isDomainError(err) && err.code === "step_up_required") {
      redirect(`/zespol/potwierdz?next=${encodeURIComponent(`/admin/kampanie/${id}?krok=podsumowanie`)}`);
    }
    return formError(err);
  }
  redirect(dynamicRoute(`/admin/kampanie/${id}?krok=wyniki`));
}

export async function lifecycleAction(_prev: FormState, form: FormData): Promise<FormState> {
  const actor = await requireAdmin();
  const id = str(form, "id");
  const op = str(form, "op");
  try {
    if (op === "pause") await pauseCampaign(actor, id);
    else if (op === "resume") await resumeCampaign(actor, id);
    else if (op === "cancel") await cancelCampaign(actor, id);
    else if (op === "duplicate") {
      const copy = await duplicateCampaign(actor, id);
      redirect(dynamicRoute(`/admin/kampanie/${copy.id}?krok=odbiorcy`));
    }
    revalidatePath(`/admin/kampanie/${id}`);
    return { ok: true };
  } catch (err) {
    if (isDomainError(err)) return formError(err);
    throw err;
  }
}

/** Event details of an event campaign. */
export async function saveEventAction(_prev: FormState, form: FormData): Promise<FormState> {
  const actor = await requireAdmin();
  try {
    const capacity = str(form, "capacity");
    await saveEvent(actor, str(form, "eventId"), {
      title: str(form, "title"),
      description: str(form, "description") || null,
      startsAt: str(form, "startsAt"),
      endsAt: str(form, "endsAt") || null,
      place: str(form, "place"),
      capacity: capacity ? Number(capacity) : null,
      rsvpDeadline: str(form, "rsvpDeadline") || null,
      vipOnly: bool(form, "vipOnly"),
      vipEarlyAccessUntil: str(form, "vipEarlyAccessUntil") || null,
      plusOnesAllowed: Number(str(form, "plusOnesAllowed") || 0),
      photoAssetId: str(form, "photoAssetId") || null,
    });
    revalidatePath(`/admin/kampanie/${str(form, "campaignId")}`);
    const t = await getTranslations("campaigns");
    return { ok: true, message: t("eventSaved") };
  } catch (err) {
    return formError(err);
  }
}

/** Door check-in (spec §7). */
export async function arrivedAction(_prev: FormState, form: FormData): Promise<FormState> {
  const actor = await requireAdmin();
  try {
    await setArrived(actor, str(form, "rsvpId"), str(form, "arrived") === "1");
    revalidatePath(`/admin/kampanie/${str(form, "campaignId")}/goscie`);
    return { ok: true };
  } catch (err) {
    return formError(err);
  }
}
