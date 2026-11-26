"use client";

import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import { MediaUploader } from "@/components/media/uploader";
import { SubmitButton } from "@/components/ui/button";
import { Checkbox, Select, TextArea } from "@/components/ui/field";
import { Notice } from "@/components/ui/layout";
import { ServerForm, useServerForm } from "@/components/ui/server-form";
import { randomId } from "@/lib/uuid";
import { postUpdateAction } from "./actions";

const STAGES = ["intake", "diagnosis", "in_progress", "replaced_parts", "done"] as const;
const RENOVATION = ["inspection", "wash_disassembly", "cleaning", "bodywork", "protection", "assembly"] as const;

/**
 * Progress update: short text + photos/videos, a stage and the notification
 * choice (none / push + e-mail / SMS). Photos join the offline upload queue
 * linked to a client-generated update id, so nothing is lost without signal.
 */
export function UpdateComposer({
  visitId,
  vehicleId,
  maxVideoMinutes,
  simpleStage,
}: {
  visitId: string;
  vehicleId: string;
  maxVideoMinutes: number;
  /** Workshop view: the stage is set from the status, and notify is none or push + e-mail (no SMS). */
  simpleStage?: string;
}) {
  const simple = simpleStage !== undefined;
  const t = useTranslations("visit");
  const tl = useTranslations("labels");
  const tw = useTranslations("workshopView.visit");
  const router = useRouter();
  const [updateId, setUpdateId] = useState(() => randomId());
  const [round, setRound] = useState(0);
  const [queued, setQueued] = useState(0);
  // The form is remounted (new key) after each post, so no reset is needed.
  const { state, formProps } = useServerForm(postUpdateAction, { resetOnSuccess: false });

  useEffect(() => {
    if (!state.ok) return;
    router.refresh();
    const id = window.setTimeout(() => {
      setUpdateId(randomId());
      setRound((r) => r + 1);
      setQueued(0);
    }, 0);
    return () => window.clearTimeout(id);
  }, [state, router]);

  return (
    <div className="space-y-4">
      <MediaUploader
        key={`u-${round}`}
        vehicleId={vehicleId}
        visitId={visitId}
        progressUpdateId={updateId}
        showStage={false}
        maxVideoMinutes={maxVideoMinutes}
        onQueued={(files) => setQueued((n) => n + files.length)}
      />
      <ServerForm key={`f-${round}`} form={formProps} className="space-y-4">
        <input type="hidden" name="id" value={visitId} />
        <input type="hidden" name="updateId" value={updateId} />
        <input type="hidden" name="mediaQueued" value={queued} />
        <TextArea id="text" name="text" label={t("updatePlaceholder")} rows={3} />
        {simple ? (
          <>
            <input type="hidden" name="stage" value={simpleStage} />
            <Select id="notify" name="notify" label={tw("notify")} defaultValue="push_email">
              {(["push_email", "none"] as const).map((n) => (
                <option key={n} value={n}>
                  {tl(`notify.${n}`)}
                </option>
              ))}
            </Select>
          </>
        ) : (
        <div className="grid gap-3 sm:grid-cols-2">
          <Select id="stage" name="stage" label={t("updateStage")} defaultValue="">
            <option value="">—</option>
            <optgroup label={tl("stages.in_progress")}>
              {STAGES.map((s) => (
                <option key={s} value={s}>
                  {tl(`stages.${s}`)}
                </option>
              ))}
            </optgroup>
            <optgroup label={tl("renovationGroup")}>
              {RENOVATION.map((s) => (
                <option key={s} value={`renovation:${s}`}>
                  {tl(`renovationSteps.${s}`)}
                </option>
              ))}
            </optgroup>
          </Select>
          <Select id="notify" name="notify" label={t("updateNotify")} defaultValue="push_email">
            {(["none", "push_email", "sms"] as const).map((n) => (
              <option key={n} value={n}>
                {tl(`notify.${n}`)}
              </option>
            ))}
          </Select>
        </div>
        )}
        <Checkbox id="internal" name="internal" label={t("internal")} />
        {state.error && <Notice tone="danger">{state.error}</Notice>}
        {state.ok && state.message && <Notice tone="success">{state.message}</Notice>}
        <SubmitButton>{t("updatePost")}</SubmitButton>
      </ServerForm>
    </div>
  );
}
