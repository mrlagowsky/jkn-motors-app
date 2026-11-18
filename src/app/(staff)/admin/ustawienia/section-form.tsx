"use client";

import { useTranslations } from "next-intl";
import type { ReactNode } from "react";
import { SubmitButton } from "@/components/ui/button";
import { Checkbox, Field, GroupError, TextArea, Toggle } from "@/components/ui/field";
import { Missing, Notice } from "@/components/ui/layout";
import { ServerForm, useServerForm } from "@/components/ui/server-form";
import { moneyToInput } from "@/lib/money";
import { saveSettingsAction } from "./actions";
import { getPath, isMissing, labelKey, SECTION_FIELDS, STATUS_KEYS, type FieldDef, type SectionKey } from "./fields";

/** A neutral chip next to a label ("wyłączone", "jeszcze nieużywane"). */
function Chip({ children }: { children: ReactNode }) {
  return <span className="rounded border border-line px-2 py-0.5 text-[13px] font-normal text-muted">{children}</span>;
}

export function SectionForm({ section, values }: { section: SectionKey; values: Record<string, unknown> }) {
  const t = useTranslations("admin.settings");
  const tf = useTranslations(`settingsFields.${section}`);
  const ts = useTranslations("statuses");
  const tc = useTranslations("common");
  const { state, formProps } = useServerForm(saveSettingsAction);
  const weekdays = t.raw("weekdays") as string[];

  const chips = (def: FieldDef, value: unknown) => (
    <>
      {isMissing(def, value) && <Missing>{tc("missingValue")}</Missing>}
      {def.emptyIsOff && value == null && <Chip>{t("off")}</Chip>}
      {def.unused && <Chip>{t("unused")}</Chip>}
    </>
  );

  return (
    <ServerForm form={formProps} fieldErrors={state.fieldErrors} className="space-y-5">
      <input type="hidden" name="_section" value={section} />
      {tf.has("_lead") && <p className="text-[15px] text-muted">{tf("_lead")}</p>}
      {SECTION_FIELDS[section].map((def) => {
        const id = `${section}-${def.path}`;
        const value = getPath(values, def.path);
        const key = labelKey(def.path);
        const label = (
          <span className="inline-flex flex-wrap items-center gap-2">
            {tf(key)}
            {chips(def, value)}
          </span>
        );
        const hint = tf.has(`${key}_hint`) ? tf(`${key}_hint`) : undefined;
        switch (def.type) {
          case "bool":
            return <Toggle key={id} id={id} name={def.path} label={label} hint={hint} defaultChecked={value === true} />;
          case "textarea":
            return <TextArea key={id} id={id} name={def.path} label={label} hint={hint} defaultValue={(value as string) ?? ""} rows={8} />;
          case "lines":
            return (
              <TextArea
                key={id}
                id={id}
                name={def.path}
                label={label}
                hint={hint ?? t("linesHint")}
                defaultValue={((value as string[]) ?? []).join("\n")}
                rows={Math.max(4, ((value as string[]) ?? []).length + 1)}
              />
            );
          case "weekdays":
            return (
              <fieldset key={id}>
                <legend className="label mb-2 inline-flex flex-wrap items-center gap-2 text-muted">
                  {tf(key)}
                  {chips(def, value)}
                </legend>
                {hint && <p className="mb-2 text-[15px] text-muted">{hint}</p>}
                <div className="flex flex-wrap gap-x-5">
                  {weekdays.map((d, i) => (
                    <Checkbox
                      key={d}
                      id={`${id}-${i + 1}`}
                      name={def.path}
                      value={String(i + 1)}
                      label={d}
                      defaultChecked={((value as number[]) ?? []).includes(i + 1)}
                    />
                  ))}
                </div>
                <GroupError name={def.path} />
              </fieldset>
            );
          case "statuses":
            return (
              <fieldset key={id}>
                <legend className="label mb-2 text-muted">{tf(key)}</legend>
                {STATUS_KEYS.map((s) => (
                  <Checkbox
                    key={s}
                    id={`${id}-${s}`}
                    name={def.path}
                    value={s}
                    label={ts(s)}
                    defaultChecked={((value as string[]) ?? []).includes(s)}
                  />
                ))}
                <GroupError name={def.path} />
              </fieldset>
            );
          case "money":
            return (
              <Field
                key={id}
                id={id}
                name={def.path}
                label={<>{label} ({t("zl")})</>}
                hint={hint}
                inputMode="decimal"
                defaultValue={moneyToInput(typeof value === "number" ? value : null)}
              />
            );
          case "int":
          case "percent":
            return (
              <Field
                key={id}
                id={id}
                name={def.path}
                label={def.type === "percent" ? <>{label} ({t("percent")})</> : label}
                hint={hint}
                inputMode="numeric"
                defaultValue={value == null ? "" : String(value)}
              />
            );
          case "time":
            return <Field key={id} id={id} name={def.path} type="time" label={label} hint={hint} defaultValue={(value as string) ?? ""} />;
          default:
            return <Field key={id} id={id} name={def.path} label={label} hint={hint} defaultValue={(value as string) ?? ""} />;
        }
      })}
      {state.error && <Notice tone="danger">{state.error}</Notice>}
      {state.message && <Notice tone="success">{state.message}</Notice>}
      <SubmitButton variant="secondary">{tc("save")}</SubmitButton>
    </ServerForm>
  );
}
