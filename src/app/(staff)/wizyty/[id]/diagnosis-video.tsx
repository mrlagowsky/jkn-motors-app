"use client";

import { useTranslations } from "next-intl";
import { useRef, useState } from "react";
import { Notice } from "@/components/ui/layout";
import { enqueueUploads, videoDurationSeconds } from "@/lib/upload-queue";

/**
 * R3 diagnosis report: record a video with the phone camera (or pick one
 * already recorded). It goes through the offline upload queue as a
 * "diagnosis" video; the upload tray refreshes the page when it's in.
 */
export function DiagnosisVideo({ vehicleId, visitId, maxVideoMinutes }: { vehicleId: string; visitId: string; maxVideoMinutes: number }) {
  const t = useTranslations("visit");
  const tm = useTranslations("media");
  const recordRef = useRef<HTMLInputElement>(null);
  const pickRef = useRef<HTMLInputElement>(null);
  const [message, setMessage] = useState<{ tone: "success" | "danger"; text: string } | null>(null);

  async function handle(list: FileList | null) {
    const file = list?.[0];
    if (!file) return;
    const seconds = await videoDurationSeconds(file);
    if (seconds && seconds > maxVideoMinutes * 60 + 1) {
      setMessage({ tone: "danger", text: tm("tooLong", { minutes: maxVideoMinutes }) });
      return;
    }
    await enqueueUploads([file], { vehicleId, visitId, stage: "diagnosis", caption: t("diagnosisCaption") });
    setMessage({ tone: "success", text: t("diagnosisQueued") });
    for (const r of [recordRef, pickRef]) if (r.current) r.current.value = "";
  }

  return (
    <div className="space-y-3">
      <div className="grid gap-2 sm:grid-cols-2">
        <button
          type="button"
          onClick={() => recordRef.current?.click()}
          className="inline-flex min-h-14 items-center justify-center gap-2 rounded-full bg-red px-5 font-bold text-on-red transition-[background-color,transform] hover:bg-red2 active:scale-[0.98]"
        >
          <span aria-hidden="true" className="h-3 w-3 animate-pulse rounded-full bg-on-red" />
          {t("diagnosisRecord")}
        </button>
        <button
          type="button"
          onClick={() => pickRef.current?.click()}
          className="inline-flex min-h-14 items-center justify-center rounded-full border border-line bg-bg2 px-5 font-bold transition-[border-color,transform] hover:border-muted active:scale-[0.98]"
        >
          {t("diagnosisPick")}
        </button>
      </div>
      <input ref={recordRef} type="file" accept="video/*" capture="environment" className="sr-only" tabIndex={-1} aria-hidden="true" onChange={(e) => void handle(e.target.files)} />
      <input ref={pickRef} type="file" accept="video/*" className="sr-only" tabIndex={-1} aria-hidden="true" onChange={(e) => void handle(e.target.files)} />
      {message && <Notice tone={message.tone}>{message.text}</Notice>}
    </div>
  );
}
