"use client";

import { useTranslations } from "next-intl";
import { useRef, useState } from "react";
import { Notice } from "@/components/ui/layout";
import { enqueueUploads } from "@/lib/upload-queue";

/** Upload a photo for this campaign (resized by the worker; appears in the picker once processed). */
export function CampaignImageUpload({ campaignId }: { campaignId: string }) {
  const t = useTranslations("campaigns");
  const input = useRef<HTMLInputElement>(null);
  const [queued, setQueued] = useState(0);
  return (
    <div className="space-y-2">
      <input
        ref={input}
        type="file"
        accept="image/*"
        multiple
        className="sr-only"
        tabIndex={-1}
        aria-hidden="true"
        onChange={async (e) => {
          const files = [...(e.target.files ?? [])];
          if (files.length === 0) return;
          await enqueueUploads(files, { vehicleId: "", campaignId });
          setQueued((n) => n + files.length);
          e.target.value = "";
        }}
      />
      <button type="button" onClick={() => input.current?.click()} className="min-h-touch w-full rounded-full border border-dashed border-line font-semibold">
        + {t("uploadImage")}
      </button>
      {queued > 0 && <Notice tone="info">{t("uploadQueued", { count: queued })}</Notice>}
    </div>
  );
}
