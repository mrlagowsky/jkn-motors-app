"use client";

import { useTranslations } from "next-intl";
import { useActionState } from "react";
import { SubmitButton } from "@/components/ui/button";
import { Toggle } from "@/components/ui/field";
import { Notice } from "@/components/ui/layout";
import type { FormState } from "@/server/actions";
import { updateConsentsAction } from "./actions";

const TOGGLES = ["service_reminders", "marketing_sms", "marketing_email", "media_use"] as const;

export function ConsentsForm({ current }: { current: Record<(typeof TOGGLES)[number], boolean> }) {
  const t = useTranslations("customer.account");
  const tc = useTranslations("consents");
  const [state, action] = useActionState<FormState, FormData>(updateConsentsAction, {});
  return (
    <form action={action} className="space-y-4">
      <div className="divide-y divide-line">
        {TOGGLES.map((key) => (
          <Toggle
            key={key}
            id={`consent-${key}`}
            name={key}
            label={tc(`${key}.label`)}
            hint={tc(`${key}.hint`)}
            defaultChecked={current[key]}
          />
        ))}
      </div>
      {state.message && <Notice tone="success">{state.message}</Notice>}
      {state.error && <Notice tone="danger">{state.error}</Notice>}
      <SubmitButton variant="secondary">{t("saveConsents")}</SubmitButton>
    </form>
  );
}
