"use client";

import type { Route } from "next";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import { SubmitButton } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { Notice } from "@/components/ui/layout";
import { ServerForm, useServerForm } from "@/components/ui/server-form";
import { staffStatusLabel } from "@/components/ui/status";
import { changeStatusAction } from "./actions";

export type NextStep = { label: string; href: string; hint?: string };

/**
 * Buttons for the allowed next statuses; rules are enforced on the server.
 * `next` are the forward steps that have their own form (quality check,
 * handover, a new check-in) — shown first, as links to that form.
 */
export function StatusChanger({ visitId, targets: all, next = [], hideCancel = false }: { visitId: string; targets: string[]; next?: NextStep[]; /** Workshop view: cancelling is the office's call. */ hideCancel?: boolean }) {
  const targets = hideCancel ? all.filter((s) => s !== "cancelled") : all;
  const t = useTranslations("visit");
  const tStatus = useTranslations("statuses");
  const ts = (s: string) => staffStatusLabel(tStatus, s);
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

  if (targets.length === 0 && next.length === 0) return null;
  return (
    <div className="space-y-3">
      {next.map((n) => (
        <div key={n.href} className="space-y-1">
          <Link href={n.href as Route} className="inline-flex min-h-touch items-center rounded-full bg-red px-5 font-bold text-on-red transition-[background-color,transform] hover:bg-red2 active:scale-[0.98]">
            {n.label}
          </Link>
          {n.hint && <p className="text-[15px] text-muted">{n.hint}</p>}
        </div>
      ))}
      <div className="flex flex-wrap gap-2">
        {targets.map((s) => (
          <button
            key={s}
            type="button"
            onClick={() => setTo(s)}
            aria-pressed={to === s}
            className={`min-h-touch rounded-full border px-4 font-semibold transition-[border-color,background-color,transform] active:scale-[0.98] ${to === s ? "border-red bg-red/15" : "border-line hover:border-muted"} ${s === "cancelled" ? "text-muted" : ""}`}
          >
            {t("moveTo", { status: ts(s) })}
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
          <SubmitButton>{ts(to)}</SubmitButton>
        </ServerForm>
      )}
    </div>
  );
}
