"use client";

import { useTranslations } from "next-intl";
import { useState, type ReactNode } from "react";
import { SubmitButton } from "@/components/ui/button";
import { Field, Select, TextArea } from "@/components/ui/field";
import { Notice } from "@/components/ui/layout";
import { ServerForm, useServerForm } from "@/components/ui/server-form";
import type { FormState } from "@/server/actions";
import { VehicleFields, type VehicleDefaults } from "./vehicle-fields";

export function VehicleForm({
  action,
  hidden,
  defaults,
  suggestions,
  withMileage,
  submitLabel,
}: {
  action: (prev: FormState, form: FormData) => Promise<FormState>;
  hidden: Record<string, string>;
  defaults?: VehicleDefaults;
  suggestions: { makes: string[]; models: { make: string; model: string }[] };
  withMileage?: boolean;
  submitLabel: string;
}) {
  const { state, formProps } = useServerForm(action);
  return (
    <ServerForm form={formProps} className="space-y-6">
      {state.error && <Notice tone="danger">{state.error}</Notice>}
      {Object.entries(hidden).map(([k, v]) => (
        <input key={k} type="hidden" name={k} value={v} />
      ))}
      <VehicleFields defaults={defaults} suggestions={suggestions} errors={state.fieldErrors} withMileage={withMileage} />
      <SubmitButton>{submitLabel}</SubmitButton>
    </ServerForm>
  );
}

export type CustomerDefaults = {
  firstName: string;
  lastName: string;
  phone: string;
  email: string;
  type: "private" | "company";
  companyName: string;
  nip: string;
  preferredChannel: string;
  staffNotes: string;
};

export function CustomerEditForm({
  action,
  id,
  defaults,
  submitLabel,
}: {
  action: (prev: FormState, form: FormData) => Promise<FormState>;
  id: string;
  defaults: CustomerDefaults;
  submitLabel: string;
}) {
  const t = useTranslations("staff.newCustomer");
  const { state, formProps } = useServerForm(action);
  const [type, setType] = useState(defaults.type);
  const f = state.fieldErrors ?? {};
  return (
    <ServerForm form={formProps} className="space-y-5">
      {state.error && <Notice tone="danger">{state.error}</Notice>}
      <input type="hidden" name="id" value={id} />
      <div className="grid gap-5 sm:grid-cols-2">
        <Field id="c_firstName" name="c_firstName" label={t("firstName")} defaultValue={defaults.firstName} error={f.firstName} />
        <Field id="c_lastName" name="c_lastName" label={t("lastName")} defaultValue={defaults.lastName} error={f.lastName} />
      </div>
      <Field id="c_phone" name="c_phone" type="tel" label={t("phone")} defaultValue={defaults.phone} error={f.phone} />
      <Field id="c_email" name="c_email" type="email" autoCapitalize="none" label={t("email")} defaultValue={defaults.email} error={f.email} />
      <fieldset>
        <legend className="label mb-2 text-muted">{t("type")}</legend>
        <div className="grid grid-cols-2 gap-3">
          {(["private", "company"] as const).map((v) => (
            <label key={v} className={`flex min-h-touch cursor-pointer items-center justify-center rounded-full border font-semibold ${type === v ? "border-red bg-red/15" : "border-line"}`}>
              <input type="radio" name="c_type" value={v} checked={type === v} onChange={() => setType(v)} className="sr-only" />
              {t(v)}
            </label>
          ))}
        </div>
      </fieldset>
      {type === "company" && (
        <div className="grid gap-5 sm:grid-cols-2">
          <Field id="c_companyName" name="c_companyName" label={t("companyName")} defaultValue={defaults.companyName} error={f.companyName} />
          <Field id="c_nip" name="c_nip" label={t("nip")} defaultValue={defaults.nip} error={f.nip} />
        </div>
      )}
      <Select id="c_preferredChannel" name="c_preferredChannel" label={t("preferredChannel")} defaultValue={defaults.preferredChannel}>
        <option value="">{t("channelNone")}</option>
        <option value="sms">{t("channelSms")}</option>
        <option value="email">{t("channelEmail")}</option>
        <option value="phone">{t("channelPhone")}</option>
      </Select>
      <TextArea id="c_staffNotes" name="c_staffNotes" label={t("staffNotes")} defaultValue={defaults.staffNotes} rows={3} />
      <SubmitButton>{submitLabel}</SubmitButton>
    </ServerForm>
  );
}

/** Generic form with field errors for simple record forms (children are the fields). */
export function RecordForm({
  action,
  submitLabel,
  children,
}: {
  action: (prev: FormState, form: FormData) => Promise<FormState>;
  submitLabel: string;
  children: (errors: Record<string, string>) => ReactNode;
}) {
  const { state, formProps } = useServerForm(action);
  return (
    <ServerForm form={formProps} className="space-y-5">
      {state.error && <Notice tone="danger">{state.error}</Notice>}
      {children(state.fieldErrors ?? {})}
      <SubmitButton>{submitLabel}</SubmitButton>
    </ServerForm>
  );
}
