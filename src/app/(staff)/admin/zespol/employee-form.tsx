"use client";

import type { Route } from "next";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { Eyebrow } from "@/components/brand/speed-lines";
import { Button, ButtonLink, SubmitButton } from "@/components/ui/button";
import { Checkbox, Field } from "@/components/ui/field";
import { Notice } from "@/components/ui/layout";
import { ServerForm, useServerForm } from "@/components/ui/server-form";
import {
  ASSISTANT_CAPABILITIES,
  CAPABILITIES,
  CAPABILITY_IMPLIES,
  DEFAULT_EMPLOYEE_CAPABILITIES,
  OFFICE_CAPABILITIES,
  type Capability,
} from "@/lib/capabilities";
import { InviteLinkPanel, type TeamFormState } from "./invite-link";

export type EmployeeFormValues = {
  id?: string;
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  role: "employee" | "admin";
  capabilities: string[];
};

type EmployeeFormProps = {
  mode: "invite" | "edit";
  initial: EmployeeFormValues;
  action: (prev: TeamFormState, form: FormData) => Promise<TeamFormState>;
};

export function EmployeeForm(props: EmployeeFormProps) {
  // "Dodaj kolejnego pracownika" after an invite starts over with a fresh form.
  const [round, setRound] = useState(0);
  return <EmployeeFormInner key={round} {...props} onAnother={() => setRound((r) => r + 1)} />;
}

function EmployeeFormInner({ mode, initial, action: serverAction, onAnother }: EmployeeFormProps & { onAnother: () => void }) {
  const t = useTranslations("admin.team");
  const tr = useTranslations("admin.roles");
  const tcap = useTranslations("admin.capabilities");
  const tc = useTranslations("common");
  const { state, formProps } = useServerForm(serverAction);
  const [role, setRole] = useState(initial.role);
  const [caps, setCaps] = useState<string[]>(initial.capabilities);
  const f = state.fieldErrors ?? {};
  const invite = (state as TeamFormState).invite;

  if (mode === "invite" && state.ok && invite) {
    return (
      <div className="space-y-6">
        <Notice tone="success">{t("inviteLink.added", { name: invite.name })}</Notice>
        <InviteLinkPanel invite={invite}>
          <div className="grid gap-3 sm:grid-cols-2">
            <ButtonLink href={`/admin/zespol/${invite.userId}` as Route} variant="secondary" block>
              {t("inviteLink.toEmployee")}
            </ButtonLink>
            <Button type="button" variant="ghost" block onClick={onAnother}>
              {t("inviteLink.another")}
            </Button>
          </div>
        </InviteLinkPanel>
      </div>
    );
  }

  const toggle = (cap: string, on: boolean) => {
    setCaps((prev) => {
      const next = new Set(prev);
      if (on) next.add(cap);
      else next.delete(cap);
      // Keep the set closed under CAPABILITY_IMPLIES, as the server stores it: ticking
      // "costs.edit" ticks "costs.view"; unticking "customers.view" unticks create/VIP/SMS.
      for (const [c, implied] of Object.entries(CAPABILITY_IMPLIES)) {
        if (on && c === cap) for (const i of implied ?? []) next.add(i);
        if (!on && (implied ?? []).includes(cap as Capability)) next.delete(c);
      }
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
            <p className="label pt-2 text-muted">{t("presetsLabel")}</p>
            <div className="flex flex-wrap gap-2 pb-2">
              {(
                [
                  ["presetWorkshop", DEFAULT_EMPLOYEE_CAPABILITIES],
                  ["presetAssistant", ASSISTANT_CAPABILITIES],
                  ["presetOffice", OFFICE_CAPABILITIES],
                ] as const
              ).map(([key, preset]) => {
                const active = preset.length === caps.length && preset.every((c) => caps.includes(c));
                return (
                  <button
                    key={key}
                    type="button"
                    aria-pressed={active}
                    className={`min-h-touch rounded-full border px-4 text-[15px] font-semibold transition-colors ${active ? "border-red bg-red/15" : "border-line hover:border-muted"}`}
                    onClick={() => setCaps([...preset])}
                  >
                    {t(key)}
                  </button>
                );
              })}
            </div>
            <p className="pb-2 text-[15px] text-muted">{t("presetHint")}</p>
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
