"use client";

import { useTranslations } from "next-intl";
import { Fragment, useActionState } from "react";
import { SubmitButton } from "@/components/ui/button";
import { Toggle } from "@/components/ui/field";
import { Notice } from "@/components/ui/layout";
import { CONSENTS_SHOWN, CUSTOMER_TOGGLES, type CustomerToggle } from "@/lib/consents";
import type { FormState } from "@/server/actions";
import { updateConsentsAction } from "./actions";

export function ConsentsForm({ current }: { current: Record<CustomerToggle, boolean> }) {
  const t = useTranslations("customer.account");
  const tc = useTranslations("consents");
  const [state, action] = useActionState<FormState, FormData>(updateConsentsAction, {});
  return (
    <form action={action} className="space-y-4">
      <div className="divide-y divide-line">
        {CUSTOMER_TOGGLES.map((key) => (
          <Fragment key={key}>
            <input type="hidden" name={CONSENTS_SHOWN} value={key} />
            <Toggle
              id={`consent-${key}`}
              name={key}
              label={tc(`${key}.label`)}
              hint={tc(`${key}.hint`)}
              defaultChecked={current[key]}
            />
          </Fragment>
        ))}
      </div>
      {state.message && <Notice tone="success">{state.message}</Notice>}
      {state.error && <Notice tone="danger">{state.error}</Notice>}
      <SubmitButton variant="secondary">{t("saveConsents")}</SubmitButton>
    </form>
  );
}
