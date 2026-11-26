"use client";

import { useTranslations } from "next-intl";
import type { ReactNode } from "react";
import { ActionBar } from "@/components/ui/action-bar";
import { SubmitButton } from "@/components/ui/button";
import { Notice } from "@/components/ui/layout";
import { formatMoney } from "@/lib/format";

/**
 * The save bar of a batch form: sticky just above the staff bottom navigation
 * (and the phone's safe area), with the gross total for costs.edit. The
 * error of the last save sits right above it, where the thumb is.
 */
export function BatchFooter({ label, gross, error }: { label: ReactNode; gross: number | null; error?: string }) {
  const t = useTranslations("itemsBatch");
  const tv = useTranslations("visit");
  return (
    <ActionBar>
      {error && <Notice tone="danger">{error}</Notice>}
      <div className="flex items-center gap-4">
        {gross != null && (
          <p className="shrink-0">
            <span className="label block text-muted">{t("totalGross")}</span>
            {/* 0 = no price (owner decision 26.11.2026): staff see a muted "bez ceny", never "0,00 zł". */}
            {gross > 0 ? (
              <span className="display text-xl" data-testid="batch-gross">{formatMoney(gross)}</span>
            ) : (
              <span className="block text-[15px] text-muted" data-testid="batch-gross">{tv("noPrice")}</span>
            )}
          </p>
        )}
        <SubmitButton className="min-w-0 flex-1">{label}</SubmitButton>
      </div>
    </ActionBar>
  );
}
