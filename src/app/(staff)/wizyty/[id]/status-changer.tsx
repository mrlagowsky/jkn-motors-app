"use client";

import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import { SubmitButton } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { Notice } from "@/components/ui/layout";
import { ServerForm, useServerForm } from "@/components/ui/server-form";
import { changeStatusAction } from "./actions";

/** Buttons for the allowed next statuses; rules are enforced on the server. */
export function StatusChanger({ visitId, targets }: { visitId: string; targets: string[] }) {
  const t = useTranslations("visit");
  const ts = useTranslations("statuses");
  const router = useRouter();
  const [to, setTo] = useState<string | null>(null);
  // The error shown belongs to the status that was tried, not the one picked since.
  const [tried, setTried] = useState<string | null>(null);
  const { state, formProps } = useServerForm(changeStatusAction);
  useEffect(() => {
    if (state.ok) {
      router.refresh();
      const id = window.setTimeout(() => setTo(null), 0);
      return () => window.clearTimeout(id);
    }
  }, [state, router]);

  if (targets.length === 0) return null;
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2">
        {targets.map((s) => (
          <button
            key={s}
            type="button"
            onClick={() => setTo(s)}
            aria-pressed={to === s}
            className={`min-h-touch rounded-full border px-4 font-semibold ${to === s ? "border-red bg-red/15" : "border-line"} ${s === "cancelled" ? "text-muted" : ""}`}
          >
            {t("moveTo", { status: ts(s as "ready") })}
          </button>
        ))}
      </div>
      {to && (
        <ServerForm form={formProps} onSubmit={() => setTried(to)} className="space-y-3 rounded-card border border-line p-4">
          <input type="hidden" name="id" value={visitId} />
          <input type="hidden" name="to" value={to} />
          {to === "waiting_parts" && (
            <>
              <Field id="parts" name="parts" label={t("partsWaiting")} />
              <Field id="partsEta" name="partsEta" type="date" label={t("partsEta")} />
            </>
          )}
          <Field id="comment" name="comment" label={t("comment")} />
          {state.error && tried === to && <Notice tone="danger">{state.error}</Notice>}
          <SubmitButton>{ts(to as "ready")}</SubmitButton>
        </ServerForm>
      )}
    </div>
  );
}
