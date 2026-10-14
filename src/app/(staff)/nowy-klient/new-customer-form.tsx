"use client";

import { useTranslations } from "next-intl";
import { useActionState, useState } from "react";
import { Button, SubmitButton } from "@/components/ui/button";
import { Field, Select, TextArea } from "@/components/ui/field";
import { Notice } from "@/components/ui/layout";
import type { FormState } from "@/server/actions";
import { createCustomerAction } from "./actions";

/** Remounting the inner form resets its action state for "add another". */
export function NewCustomerForm() {
  const [round, setRound] = useState(0);
  return <NewCustomerFormInner key={round} onAnother={() => setRound((r) => r + 1)} />;
}

function NewCustomerFormInner({ onAnother }: { onAnother: () => void }) {
  const t = useTranslations("staff.newCustomer");
  const [state, action] = useActionState<FormState, FormData>(createCustomerAction, {});
  const [type, setType] = useState(state.data?.type || "private");

  if (state.ok) {
    return (
      <div className="space-y-6">
        <Notice tone="success">
          <p className="font-bold">{t("doneTitle")}</p>
          <p>{state.message}</p>
        </Notice>
        <Button type="button" variant="secondary" block onClick={onAnother}>
          {t("another")}
        </Button>
      </div>
    );
  }

  const f = state.fieldErrors ?? {};
  const d = state.data ?? {};
  return (
    <form action={action} className="space-y-5" noValidate>
      {state.error && <Notice tone="danger">{state.error}</Notice>}
      <div className="grid gap-5 sm:grid-cols-2">
        <Field id="firstName" name="firstName" label={t("firstName")} autoComplete="off" required defaultValue={d.firstName} error={f.firstName} />
        <Field id="lastName" name="lastName" label={t("lastName")} autoComplete="off" required defaultValue={d.lastName} error={f.lastName} />
      </div>
      <Field
        id="phone"
        name="phone"
        type="tel"
        inputMode="tel"
        label={t("phone")}
        hint={t("phoneHint")}
        required
        defaultValue={d.phone}
        error={f.phone}
      />
      <Field
        id="email"
        name="email"
        type="email"
        inputMode="email"
        autoCapitalize="none"
        label={t("email")}
        hint={t("emailHint")}
        defaultValue={d.email}
        error={f.email}
      />
      <fieldset className="space-y-2">
        <legend className="label mb-2 text-muted">{t("type")}</legend>
        <div className="grid grid-cols-2 gap-3">
          {(["private", "company"] as const).map((v) => (
            <label
              key={v}
              className={`flex min-h-touch cursor-pointer items-center justify-center rounded-full border font-semibold ${
                type === v ? "border-red bg-red/15" : "border-line"
              }`}
            >
              <input type="radio" name="type" value={v} checked={type === v} onChange={() => setType(v)} className="sr-only" />
              {t(v)}
            </label>
          ))}
        </div>
      </fieldset>
      {type === "company" && (
        <div className="grid gap-5 sm:grid-cols-2">
          <Field id="companyName" name="companyName" label={t("companyName")} defaultValue={d.companyName} error={f.companyName} />
          <Field id="nip" name="nip" label={t("nip")} inputMode="numeric" defaultValue={d.nip} error={f.nip} />
        </div>
      )}
      <Select id="preferredChannel" name="preferredChannel" label={t("preferredChannel")} defaultValue={d.preferredChannel ?? ""}>
        <option value="">{t("channelNone")}</option>
        <option value="sms">{t("channelSms")}</option>
        <option value="email">{t("channelEmail")}</option>
        <option value="phone">{t("channelPhone")}</option>
      </Select>
      <TextArea id="staffNotes" name="staffNotes" label={t("staffNotes")} defaultValue={d.staffNotes} />
      <SubmitButton>{t("submit")}</SubmitButton>
    </form>
  );
}
