"use client";

import { useTranslations } from "next-intl";
import { useRef, useState } from "react";
import { Notice } from "@/components/ui/layout";
import { enqueueUploads } from "@/lib/upload-queue";

type Car = { visitId: string; vehicleId: string; label: string; sub: string; stage: string };

/**
 * Quick photo: pick a car in the workshop, the camera opens — two taps,
 * usable in gloves (spec §9). The photo joins the offline upload queue.
 */
export function QuickPhoto({ cars }: { cars: Car[] }) {
  const t = useTranslations("quickPhoto");
  const input = useRef<HTMLInputElement>(null);
  const [target, setTarget] = useState<Car | null>(null);
  const [sent, setSent] = useState(false);

  return (
    <div className="space-y-3">
      {sent && <Notice tone="success">{t("sent")}</Notice>}
      <ul className="grid gap-3">
        {cars.map((c) => (
          <li key={c.visitId}>
            <button
              type="button"
              onClick={() => {
                setTarget(c);
                setSent(false);
                input.current?.click();
              }}
              className="flex min-h-[72px] w-full flex-col items-start justify-center rounded-card border border-line bg-bg2 px-5 text-left hover:border-red"
            >
              <span className="text-lg font-bold">{c.label}</span>
              <span className="text-[15px] text-muted">{c.sub}</span>
            </button>
          </li>
        ))}
      </ul>
      <input
        ref={input}
        type="file"
        accept="image/*"
        capture="environment"
        multiple
        className="sr-only"
        tabIndex={-1}
        aria-hidden="true"
        onChange={async (e) => {
          const files = e.target.files ? [...e.target.files] : [];
          if (!files.length || !target) return;
          await enqueueUploads(files, { vehicleId: target.vehicleId, visitId: target.visitId, stage: target.stage });
          setSent(true);
          e.target.value = "";
        }}
      />
    </div>
  );
}
