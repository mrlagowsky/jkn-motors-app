"use client";

import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useEffect, useRef, useState } from "react";
import { SpeedLines } from "@/components/brand/speed-lines";
import { ACTION_BAR_TOP_VAR, STAFF_NAV_PX } from "@/components/ui/action-bar";
import { dismissFailures, startQueue, subscribe, type QueueState } from "@/lib/upload-queue";

/** Above the bottom navigation and the safe area, and above a form's sticky submit bar when one is on screen. */
const TRAY_BOTTOM = `max(calc(${STAFF_NAV_PX + 19}px + env(safe-area-inset-bottom)), calc(var(${ACTION_BAR_TOP_VAR}, 0px) + 12px))`;

/** Floating status of the staff upload queue, above the bottom navigation (and any ActionBar). */
export function UploadTray() {
  const t = useTranslations("uploads");
  const router = useRouter();
  const [s, setS] = useState<QueueState | null>(null);
  const lastCompleted = useRef(0);

  useEffect(() => {
    startQueue();
    return subscribe((next) => {
      setS(next);
      if (next.completed !== lastCompleted.current) {
        lastCompleted.current = next.completed;
        router.refresh();
      }
    });
  }, [router]);

  if (!s || (s.pending === 0 && !s.current && s.failed.length === 0)) return null;
  return (
    <div role="status" aria-live="polite" data-testid="upload-tray" style={{ bottom: TRAY_BOTTOM }} className="fixed inset-x-0 z-30 mx-auto w-[min(calc(100%-2rem),28rem)]">
      <div className="space-y-1 rounded-card border border-line bg-bg2/95 px-4 py-3 text-[15px] shadow-lg backdrop-blur">
        {s.offline && s.pending > 0 ? (
          <p className="text-warning">{t("offline")}</p>
        ) : s.current ? (
          <p className="flex items-center gap-3">
            <SpeedLines animated />
            <span className="truncate">{t("uploading", { name: s.current.name, progress: s.current.progress })}</span>
          </p>
        ) : null}
        {s.pending > 1 && <p className="text-muted">{t("pending", { count: s.pending })}</p>}
        {s.failed.map((f, i) => (
          <p key={`${f.name}-${i}`} className="text-danger">
            {t("failed", { name: f.name })}
          </p>
        ))}
        {s.failed.length > 0 && (
          <button type="button" onClick={dismissFailures} className="-mx-2 inline-flex min-h-touch items-center px-2 font-semibold underline underline-offset-4">
            {t("dismiss")}
          </button>
        )}
      </div>
    </div>
  );
}
