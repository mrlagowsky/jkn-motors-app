"use server";

import { getTranslations } from "next-intl/server";
import { redirect } from "next/navigation";
import { dynamicRoute, requireStaff } from "@/server/auth/next";
import { intOrNull, readIntakeProtocol } from "@/server/form-input";
import { deleteMedia, updateMedia, type MediaStage } from "@/server/media/service";
import { recordQuoteDecision, sendQuote, withdrawQuote } from "@/server/quotes/service";
import { deleteItem } from "@/server/visits/items";
import type { VisitStatus } from "@/server/visits/rules";
import {
  changeStatus,
  closeBackfill,
  handOver,
  overrideQualityCheck,
  recordQualityCheck,
  recordScopeApproval,
  setDiagnosisNoVideoReason,
  setIntakeChecklist,
  setIntakeProtocol,
  setSelfAssigned,
  updateVisitDetails,
} from "@/server/visits/service";
import { postProgressUpdate, type NotifyChoice } from "@/server/visits/updates";
import { validationError } from "@/server/errors";
import { bool, formError, str, type FormState } from "@/server/actions";

const strings = (form: FormData, key: string) => form.getAll(key).filter((v): v is string => typeof v === "string");

async function run(fn: () => Promise<unknown>, message?: string): Promise<FormState> {
  try {
    await fn();
    return { ok: true, message };
  } catch (err) {
    return formError(err);
  }
}

export async function changeStatusAction(_prev: FormState, form: FormData): Promise<FormState> {
  const actor = await requireStaff();
  return run(() =>
    changeStatus(actor, str(form, "id"), str(form, "to") as VisitStatus, {
      comment: str(form, "comment") || null,
      parts: str(form, "parts") || null,
      partsEta: str(form, "partsEta") || null,
    }),
  );
}

export async function intakeAction(_prev: FormState, form: FormData): Promise<FormState> {
  const actor = await requireStaff();
  return run(() => setIntakeChecklist(actor, str(form, "id"), strings(form, "intake")));
}

export async function intakeProtocolAction(_prev: FormState, form: FormData): Promise<FormState> {
  const actor = await requireStaff();
  // The card always sends the "protocol" marker; without it every answer reads as "not asked".
  const protocol = readIntakeProtocol(form) ?? { testDrive: "", wash: "", oldParts: "", dirty: false, notes: "" };
  return run(() => setIntakeProtocol(actor, str(form, "id"), protocol));
}

export async function scopeAction(_prev: FormState, form: FormData): Promise<FormState> {
  const actor = await requireStaff();
  return run(() =>
    recordScopeApproval(actor, str(form, "id"), {
      method: str(form, "method"),
      at: str(form, "at") || null,
      note: str(form, "note") || null,
      editReason: str(form, "editReason") || null,
    }),
  );
}

export async function noVideoReasonAction(_prev: FormState, form: FormData): Promise<FormState> {
  const actor = await requireStaff();
  return run(() => setDiagnosisNoVideoReason(actor, str(form, "id"), str(form, "reason")));
}

export async function detailsAction(_prev: FormState, form: FormData): Promise<FormState> {
  const actor = await requireStaff();
  return run(() =>
    updateVisitDetails(actor, str(form, "id"), {
      eta: str(form, "eta") || null,
      assignedEmployeeIds: strings(form, "assigned"),
      customerRequest: str(form, "customerRequest"),
      editReason: str(form, "editReason") || null,
    }),
  );
}

/** "Biorę to auto" (on=1) / "Oddaj" (on=0): add or remove only myself. */
export async function assignSelfAction(_prev: FormState, form: FormData): Promise<FormState> {
  const actor = await requireStaff();
  return run(() => setSelfAssigned(actor, str(form, "id"), str(form, "on") === "1"));
}

export async function qualityCheckAction(_prev: FormState, form: FormData): Promise<FormState> {
  const actor = await requireStaff();
  return run(() => recordQualityCheck(actor, str(form, "id"), { checked: strings(form, "qc"), comment: str(form, "comment") || null }));
}

export async function overrideAction(_prev: FormState, form: FormData): Promise<FormState> {
  const actor = await requireStaff();
  return run(() => overrideQualityCheck(actor, str(form, "id"), str(form, "reason")));
}

export async function handoverAction(_prev: FormState, form: FormData): Promise<FormState> {
  const actor = await requireStaff();
  return run(async () => {
    const km = intOrNull(str(form, "mileageOut"));
    if (km == null || Number.isNaN(km)) throw validationError([{ field: "mileageOut", code: "invalid_mileage" }]);
    await handOver(actor, str(form, "id"), {
      mileageOut: { value: km, unit: str(form, "unit") === "mi" ? "mi" : "km" },
      partsShown: bool(form, "partsShown"),
      partsNotShownReason: str(form, "partsNotShownReason") || null,
      summary: str(form, "summary") || null,
    });
  });
}

export async function closeBackfillAction(_prev: FormState, form: FormData): Promise<FormState> {
  const actor = await requireStaff();
  return run(() => closeBackfill(actor, str(form, "id")));
}

export async function sendQuoteAction(_prev: FormState, form: FormData): Promise<FormState> {
  const actor = await requireStaff();
  const t = await getTranslations("quotes");
  return run(
    () =>
      sendQuote(actor, str(form, "id"), {
        type: str(form, "type") === "additional" ? "additional" : "initial",
        message: str(form, "message") || null,
        reason: str(form, "reason") || null,
        mediaIds: strings(form, "media"),
      }),
    t("sent"),
  );
}

export async function quoteDecisionAction(_prev: FormState, form: FormData): Promise<FormState> {
  const actor = await requireStaff();
  const m = str(form, "method");
  return run(() =>
    recordQuoteDecision(actor, str(form, "quoteId"), {
      accept: str(form, "decision") === "accept",
      method: m === "in_person" || m === "sms" ? m : "phone",
      note: str(form, "note") || null,
    }),
  );
}

export async function withdrawQuoteAction(_prev: FormState, form: FormData): Promise<FormState> {
  const actor = await requireStaff();
  return run(() => withdrawQuote(actor, str(form, "quoteId")));
}

export async function deleteItemAction(_prev: FormState, form: FormData): Promise<FormState> {
  const actor = await requireStaff();
  return run(() => deleteItem(actor, str(form, "itemId"), str(form, "editReason") || null));
}

export async function postUpdateAction(_prev: FormState, form: FormData): Promise<FormState> {
  const actor = await requireStaff();
  const t = await getTranslations("visit");
  try {
    const n = str(form, "notify");
    const notify: NotifyChoice = n === "sms" || n === "push_email" ? n : "none";
    const r = await postProgressUpdate(actor, str(form, "id"), {
      id: str(form, "updateId") || null,
      text: str(form, "text") || null,
      stage: str(form, "stage") || null,
      notify,
      visibleToCustomer: !bool(form, "internal"),
      mediaQueued: intOrNull(str(form, "mediaQueued")) ?? 0,
    });
    return {
      ok: true,
      message: notify === "none" ? t("updateSaved") : r.notified ? t("updatePosted") : t("updateBundled"),
    };
  } catch (err) {
    return formError(err);
  }
}

export async function mediaFlagsAction(_prev: FormState, form: FormData): Promise<FormState> {
  const actor = await requireStaff();
  return run(() =>
    updateMedia(actor, str(form, "assetId"), {
      caption: str(form, "caption"),
      stage: (str(form, "stage") || null) as MediaStage | null,
      visibleToCustomer: bool(form, "visibleToCustomer"),
      platesBlurred: bool(form, "platesBlurred"),
      marketingOk: bool(form, "marketingOk"),
      editReason: str(form, "editReason") || null,
    }),
  );
}

export async function deleteMediaAction(_prev: FormState, form: FormData): Promise<FormState> {
  const actor = await requireStaff();
  const visitId = str(form, "visitId");
  try {
    await deleteMedia(actor, str(form, "assetId"), str(form, "editReason") || null);
  } catch (err) {
    return formError(err);
  }
  redirect(dynamicRoute(`/wizyty/${visitId}?tab=media`));
}
