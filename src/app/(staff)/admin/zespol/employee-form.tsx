"use client";

import { useTranslations } from "next-intl";
import { useState } from "react";
import { Eyebrow } from "@/components/brand/speed-lines";
import { SubmitButton } from "@/components/ui/button";
import { Checkbox, Field } from "@/components/ui/field";
import { Notice } from "@/components/ui/layout";
import { ServerForm, useServerForm } from "@/components/ui/server-form";
import type { FormState } from "@/server/actions";

const CAPABILITIES = [
  "customers.create",
  "customers.vip",
  "costs.view",
  "costs.edit",
  "sms.send",
  "records.close",
  "records.edit_closed",
] as const;
const DEFAULT_SET = ["customers.create", "customers.vip", "costs.view", "costs.edit", "sms.send", "records.close"];
const NO_COSTS_SET = ["customers.create", "customers.vip", "sms.send", "records.close"];

export type EmployeeFormValues = {
  id?: string;
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  role: "employee" | "admin";
  capabilities: string[];
};

export function EmployeeForm({
  mode,
  initial,
  action: serverAction,
}: {
  mode: "invite" | "edit";
  initial: EmployeeFormValues;
  action: (prev: FormState, form: FormData) => Promise<FormState>;
}) {
  const t = useTranslations("admin.team");
  const tr = useTranslations("admin.roles");
  const tcap = useTranslations("admin.capabilities");
  const tc = useTranslations("common");
  const { state, formProps } = useServerForm(serverAction);
  const [role, setRole] = useState(initial.role);
  const [caps, setCaps] = useState<string[]>(initial.capabilities);
  const f = state.fieldErrors ?? {};

  const toggle = (cap: string, on: boolean) => {
    setCaps((prev) => {
      const next = new Set(prev);
      if (on) next.add(cap);
      else next.delete(cap);
      if (cap === "costs.edit" && on) next.add("costs.view");
      if (cap === "costs.view" && !on) next.delete("costs.edit");
      return CAPABILITIES.filter((c) => next.has(c));
    });
  };

  return (
    <ServerForm form={formProps} className="space-y-6">
      {state.error && <Notice tone="danger">{state.error}</Notice>}
      {state.message && <Notice tone="success">{state.message}</Notice>}
      {initial.id && <input type="hidden" name="id" value={initial.id} />}
      <div className="grid gap-5 sm:grid-cols-2">
        <Field id="firstName" name="firstName" label={t("firstName")} defaultValue={initial.firstName} required error={f.firstName} />
        <Field id="lastName" name="lastName" label={t("lastName")} defaultValue={initial.lastName} />
      </div>
      {mode === "invite" ? (
        <Field
          id="email"
          name="email"
          type="email"
          autoCapitalize="none"
          label={t("email")}
          defaultValue={initial.email}
          required
          error={f.email}
        />
      ) : (
        <div>
          <p className="label text-muted">{t("email")}</p>
          <p className="break-all">{initial.email}</p>
        </div>
      )}
      <Field id="phone" name="phone" type="tel" label={`${t("phone")} (${tc("optional")})`} defaultValue={initial.phone} error={f.phone} />

      <fieldset>
        <legend className="label mb-2 text-muted">{t("role")}</legend>
        <div className="grid grid-cols-2 gap-3">
          {(["employee", "admin"] as const).map((r) => (
            <label
              key={r}
              className={`flex min-h-touch cursor-pointer items-center justify-center rounded-full border font-semibold ${
                role === r ? "border-red bg-red/15" : "border-line"
              }`}
            >
              <input type="radio" name="role" value={r} checked={role === r} onChange={() => setRole(r)} className="sr-only" />
              {tr(r)}
            </label>
          ))}
        </div>
      </fieldset>

      <fieldset className="space-y-2">
        <legend className="w-full">
          <Eyebrow>{t("capabilities")}</Eyebrow>
        </legend>
        {role === "admin" ? (
          <p className="text-muted">{t("capabilitiesAdminHint")}</p>
        ) : (
          <>
            <div className="flex flex-wrap gap-2 py-2">
              <button type="button" className="rounded-full border border-line px-4 py-2 text-[15px]" onClick={() => setCaps(DEFAULT_SET)}>
                {t("presetDefault")}
              </button>
              <button type="button" className="rounded-full border border-line px-4 py-2 text-[15px]" onClick={() => setCaps(NO_COSTS_SET)}>
                {t("presetNoCosts")}
              </button>
            </div>
            {CAPABILITIES.map((cap) => (
              <Checkbox
                key={cap}
                id={`cap-${cap}`}
                name="capabilities"
                value={cap}
                label={tcap(cap.replace(".", "_"))}
                checked={caps.includes(cap)}
                onChange={(e) => toggle(cap, e.currentTarget.checked)}
              />
            ))}
          </>
        )}
      </fieldset>

      <SubmitButton>{mode === "invite" ? t("submitInvite") : t("saveChanges")}</SubmitButton>
    </ServerForm>
  );
}
