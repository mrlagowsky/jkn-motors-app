"use client";

import { useTranslations } from "next-intl";
import { useState } from "react";
import { maskVin } from "@/lib/vehicle";

/** VIN masked to the last 6 characters; tap to reveal (spec §8). */
export function VinReveal({ vin }: { vin: string }) {
  const t = useTranslations("car");
  const [shown, setShown] = useState(false);
  return (
    <button type="button" onClick={() => setShown((s) => !s)} aria-label={t("reveal")} className="min-h-touch text-left font-mono tracking-wider break-all">
      {shown ? vin : maskVin(vin)}
    </button>
  );
}
