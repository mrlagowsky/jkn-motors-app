"use client";

import { useTranslations } from "next-intl";
import { useEffect, useRef, useState } from "react";
import { normalizeVin } from "@/lib/vehicle";

/**
 * Camera VIN barcode reader (spec §3; common on US cars — Code 39, Data
 * Matrix, QR). Loaded on demand so the library never ships to customers.
 */
export function VinScanner({ onResult, onClose }: { onResult: (vin: string) => void; onClose: () => void }) {
  const t = useTranslations("vehicleForm");
  const videoRef = useRef<HTMLVideoElement>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let stop: (() => void) | undefined;
    let cancelled = false;
    (async () => {
      try {
        const [{ BrowserMultiFormatReader }, { BarcodeFormat, DecodeHintType }] = await Promise.all([
          import("@zxing/browser"),
          import("@zxing/library"),
        ]);
        const hints = new Map();
        hints.set(DecodeHintType.POSSIBLE_FORMATS, [BarcodeFormat.CODE_39, BarcodeFormat.CODE_128, BarcodeFormat.DATA_MATRIX, BarcodeFormat.QR_CODE]);
        const reader = new BrowserMultiFormatReader(hints);
        if (cancelled || !videoRef.current) return;
        const controls = await reader.decodeFromVideoDevice(undefined, videoRef.current, (result) => {
          if (!result) return;
          // Code 39 VIN labels often carry a leading "I" (import marker).
          const text = normalizeVin(result.getText()).replace(/^I(?=[A-HJ-NPR-Z0-9]{17}$)/, "");
          if (/^[A-HJ-NPR-Z0-9]{17}$/.test(text)) {
            controls.stop();
            onResult(text);
          }
        });
        stop = () => controls.stop();
      } catch {
        setError(t("cameraError"));
      }
    })();
    return () => {
      cancelled = true;
      stop?.();
    };
  }, [onResult, t]);

  return (
    <div role="dialog" aria-modal="true" aria-label={t("scanTitle")} className="fixed inset-0 z-[90] flex flex-col bg-brand-black">
      <p className="px-4 pt-[max(1rem,env(safe-area-inset-top))] pb-3 text-center font-semibold">{t("scanTitle")}</p>
      <div className="relative flex-1">
        <video ref={videoRef} className="h-full w-full object-cover" muted playsInline />
        <div aria-hidden="true" className="pointer-events-none absolute inset-x-6 top-1/2 h-24 -translate-y-1/2 rounded-card border-2 border-red" />
      </div>
      {error && <p className="px-4 py-3 text-center text-danger">{error}</p>}
      <div className="p-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
        <button type="button" onClick={onClose} className="min-h-touch w-full rounded-full border border-line font-bold">
          {t("scanCancel")}
        </button>
      </div>
    </div>
  );
}
