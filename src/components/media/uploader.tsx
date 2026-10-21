"use client";

import { useTranslations } from "next-intl";
import { useRef, useState } from "react";
import { Select } from "@/components/ui/field";
import { Notice } from "@/components/ui/layout";
import { enqueueUploads, videoDurationSeconds } from "@/lib/upload-queue";

const STAGES = ["intake", "diagnosis", "in_progress", "replaced_parts", "done"] as const;

/**
 * Camera / video / gallery pickers that hand files to the offline upload
 * queue (spec §4). Large buttons for gloved hands.
 */
export function MediaUploader({
  vehicleId,
  visitId,
  serviceItemId,
  progressUpdateId,
  defaultStage = "in_progress",
  showStage = true,
  maxVideoMinutes = 5,
  compact = false,
  onQueued,
}: {
  vehicleId: string;
  visitId?: string | null;
  serviceItemId?: string | null;
  progressUpdateId?: string | null;
  defaultStage?: (typeof STAGES)[number] | null;
  showStage?: boolean;
  maxVideoMinutes?: number;
  compact?: boolean;
  onQueued?: (files: File[]) => void;
}) {
  const t = useTranslations("media");
  const ts = useTranslations("labels.stages");
  const [stage, setStage] = useState<string>(defaultStage ?? "");
  const [caption, setCaption] = useState("");
  const [message, setMessage] = useState<{ tone: "success" | "danger"; text: string } | null>(null);
  const photoRef = useRef<HTMLInputElement>(null);
  const videoRef = useRef<HTMLInputElement>(null);
  const galleryRef = useRef<HTMLInputElement>(null);

  async function handle(list: FileList | null) {
    if (!list?.length) return;
    const files = [...list];
    for (const f of files) {
      if (f.type.startsWith("video/")) {
        const seconds = await videoDurationSeconds(f);
        if (seconds && seconds > maxVideoMinutes * 60 + 1) {
          setMessage({ tone: "danger", text: t("tooLong", { minutes: maxVideoMinutes }) });
          return;
        }
      }
    }
    const metadata: Record<string, string> = { vehicleId };
    if (visitId) metadata.visitId = visitId;
    if (serviceItemId) metadata.serviceItemId = serviceItemId;
    if (progressUpdateId) metadata.progressUpdateId = progressUpdateId;
    if (stage) metadata.stage = stage;
    if (caption.trim()) metadata.caption = caption.trim();
    await enqueueUploads(files, metadata);
    onQueued?.(files);
    setMessage({ tone: "success", text: t("queued", { count: files.length }) });
    setCaption("");
    for (const r of [photoRef, videoRef, galleryRef]) if (r.current) r.current.value = "";
  }

  const btn = "flex min-h-14 flex-1 items-center justify-center rounded-card border border-line bg-bg2 px-3 text-center font-bold hover:border-muted";
  return (
    <div className="space-y-3">
      {showStage && (
        <div className={`grid gap-3 ${compact ? "" : "sm:grid-cols-2"}`}>
          <Select id={`stage-${visitId ?? vehicleId}`} label={t("stage")} value={stage} onChange={(e) => setStage(e.target.value)}>
            <option value="">—</option>
            {STAGES.map((s) => (
              <option key={s} value={s}>
                {ts(s)}
              </option>
            ))}
          </Select>
          <div>
            <label htmlFor={`caption-${visitId ?? vehicleId}`} className="label mb-2 block text-muted">
              {t("caption")}
            </label>
            <input
              id={`caption-${visitId ?? vehicleId}`}
              value={caption}
              onChange={(e) => setCaption(e.target.value)}
              className="block min-h-touch w-full rounded-[10px] border border-line bg-bg2 px-4"
            />
          </div>
        </div>
      )}
      <div className="flex gap-2">
        <button type="button" className={btn} onClick={() => photoRef.current?.click()}>
          {t("takePhoto")}
        </button>
        <button type="button" className={btn} onClick={() => videoRef.current?.click()}>
          {t("recordVideo")}
        </button>
        <button type="button" className={btn} onClick={() => galleryRef.current?.click()}>
          {t("fromGallery")}
        </button>
      </div>
      <input ref={photoRef} type="file" accept="image/*" capture="environment" className="sr-only" tabIndex={-1} aria-hidden="true" onChange={(e) => void handle(e.target.files)} />
      <input ref={videoRef} type="file" accept="video/*" capture="environment" className="sr-only" tabIndex={-1} aria-hidden="true" onChange={(e) => void handle(e.target.files)} />
      <input ref={galleryRef} type="file" accept="image/*,video/*" multiple className="sr-only" tabIndex={-1} aria-hidden="true" onChange={(e) => void handle(e.target.files)} />
      {message && <Notice tone={message.tone}>{message.text}</Notice>}
    </div>
  );
}
