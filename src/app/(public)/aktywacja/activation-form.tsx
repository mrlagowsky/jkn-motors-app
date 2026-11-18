"use client";

import { useTranslations } from "next-intl";
import { Fragment, useActionState } from "react";
import { Eyebrow } from "@/components/brand/speed-lines";
import { SubmitButton } from "@/components/ui/button";
import { Field, Toggle } from "@/components/ui/field";
import { Notice } from "@/components/ui/layout";
import { CONSENTS_SHOWN, CUSTOMER_TOGGLES, type CustomerToggle } from "@/lib/consents";
import type { FormState } from "@/server/actions";

export function ActivationForm({
  action: serverAction,
  token,
  firstName,
  lastName,
  privacyNotice,
  contactEmail,
  current,
}: {
  action: (prev: FormState, form: FormData) => Promise<FormState>;
  token?: string;
  firstName: string;
  lastName: string;
  privacyNotice: string | null;
  /** Shown instead of the notice while the admin hasn't entered it yet. */
  contactEmail: string;
  /**
   * The consents the customer already has (e.g. given at the counter on the
   * staff phone). Required: the form saves every toggle it shows, so an
   * unfilled toggle would withdraw a consent the customer gave.
   */
  current: Record<CustomerToggle, boolean>;
}) {
  const t = useTranslations("activation");
  const tc = useTranslations("consents");
  const [state, action] = useActionState<FormState, FormData>(serverAction, {});
  return (
    <form action={action} className="space-y-8" noValidate>
      {state.error && <Notice tone="danger">{state.error}</Notice>}
      {token && <input type="hidden" name="token" value={token} />}
      <div className="space-y-4">
        <Field
          id="firstName"
          name="firstName"
          label={t("firstName")}
          defaultValue={firstName}
          autoComplete="given-name"
          required
          error={state.fieldErrors?.firstName}
        />
        <Field id="lastName" name="lastName" label={t("lastName")} defaultValue={lastName} autoComplete="family-name" />
      </div>

      <section aria-labelledby="consents-title" className="space-y-2">
        <Eyebrow>
          <span id="consents-title">{t("consentsTitle")}</span>
        </Eyebrow>
        <p className="text-[15px] text-muted">{t("consentsLead")}</p>
        <div className="divide-y divide-line">
          {CUSTOMER_TOGGLES.map((key) => (
            <Fragment key={key}>
              <input type="hidden" name={CONSENTS_SHOWN} value={key} />
              <Toggle id={key} name={key} label={tc(`${key}.label`)} hint={tc(`${key}.hint`)} defaultChecked={current[key]} />
            </Fragment>
          ))}
        </div>
      </section>

      <section aria-labelledby="notice-title" className="space-y-2">
        <h2 id="notice-title" className="label text-muted">
          {t("noticeTitle")}
        </h2>
        <p className="whitespace-pre-line text-[15px] text-muted">{privacyNotice ?? t("noticeMissing", { email: contactEmail })}</p>
      </section>

      <SubmitButton>{t("submit")}</SubmitButton>
    </form>
  );
}
