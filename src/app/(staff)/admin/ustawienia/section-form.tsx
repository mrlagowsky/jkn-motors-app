"use client";

import { useTranslations } from "next-intl";
import { SubmitButton } from "@/components/ui/button";
import { Checkbox, Field, TextArea, Toggle } from "@/components/ui/field";
import { Missing, Notice } from "@/components/ui/layout";
import { ServerForm, useServerForm } from "@/components/ui/server-form";
import { saveSettingsAction } from "./actions";
import { getPath, labelKey, SECTION_FIELDS, STATUS_KEYS, type SectionKey } from "./fields";

function moneyToInput(grosze: unknown) {
  return typeof grosze === "number" ? (grosze / 100).toFixed(2).replace(".", ",") : "";
}

export function SectionForm({ section, values }: { section: SectionKey; values: Record<string, unknown> }) {
  const t = useTranslations("admin.settings");
  const tf = useTranslations(`settingsFields.${section}`);
  const ts = useTranslations("statuses");
  const tc = useTranslations("common");
  const { state, formProps } = useServerForm(saveSettingsAction);
  const weekdays = t.raw("weekdays") as string[];

  return (
    <ServerForm form={formProps} className="space-y-5">
      <input type="hidden" name="_section" value={section} />
      {SECTION_FIELDS[section].map((def) => {
        const id = `${section}-${def.path}`;
        const value = getPath(values, def.path);
        const key = labelKey(def.path);
        const label = (
          <span className="inline-flex flex-wrap items-center gap-2">
            {tf(key)}
            {def.nullable && (value === null || value === undefined) && <Missing>{tc("missingValue")}</Missing>}
          </span>
        );
        const hint = tf.has(`${key}_hint`) ? tf(`${key}_hint`) : undefined;
        switch (def.type) {
          case "bool":
            return <Toggle key={id} id={id} name={def.path} label={tf(key)} hint={hint} defaultChecked={value === true} />;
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
                  {def.nullable && ((value as number[]) ?? []).length === 0 && <Missing>{tc("missingValue")}</Missing>}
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
                defaultValue={moneyToInput(value)}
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
          case "monthDay":
            return (
              <Field key={id} id={id} name={def.path} label={label} hint={hint} placeholder="MM-DD" defaultValue={(value as string) ?? ""} />
            );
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
