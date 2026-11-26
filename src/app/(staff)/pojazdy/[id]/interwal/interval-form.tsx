"use client";

import { useTranslations } from "next-intl";
import { SubmitButton } from "@/components/ui/button";
import { Field, TextArea, Toggle } from "@/components/ui/field";
import { Notice } from "@/components/ui/layout";
import { ServerForm, useServerForm } from "@/components/ui/server-form";
import { saveIntervalAction } from "./actions";

/**
 * One action's interval for one car: km, months, a note, "Przelicz bieżący
 * termin" (on by default) and Zapisz / Przywróć z katalogu (only when the car
 * has its own interval). Both buttons post the same form, so the toggle
 * counts for either.
 */
export function IntervalForm({
  vehicleId,
  serviceActionId,
  defaults,
  catalogKm,
  catalogMonths,
  applyHint,
  canReset,
}: {
  vehicleId: string;
  serviceActionId: string;
  defaults: { intervalKm: string; intervalMonths: string; note: string };
  catalogKm: string;
  catalogMonths: string;
  applyHint: string;
  canReset: boolean;
}) {
  const t = useTranslations("intervalForm");
  const { state, formProps } = useServerForm(saveIntervalAction, { resetOnSuccess: false });
  return (
    <ServerForm
      form={formProps}
      fieldErrors={state.fieldErrors}
      className="space-y-5"
      onSubmit={(e) => {
        const submitter = (e.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null;
        if (submitter?.value === "reset" && !window.confirm(t("resetConfirm"))) e.preventDefault();
      }}
    >
      <input type="hidden" name="vehicleId" value={vehicleId} />
      <input type="hidden" name="serviceActionId" value={serviceActionId} />
      <div className="grid grid-cols-2 gap-3">
        <Field
          id="intervalKm"
          name="intervalKm"
          inputMode="numeric"
          autoComplete="off"
          label={t("km")}
          placeholder={catalogKm}
          defaultValue={defaults.intervalKm}
          hint={t("catalog", { value: catalogKm || t("catalogNone") })}
        />
        <Field
          id="intervalMonths"
          name="intervalMonths"
          inputMode="numeric"
          autoComplete="off"
          label={t("months")}
          placeholder={catalogMonths}
          defaultValue={defaults.intervalMonths}
          hint={t("catalog", { value: catalogMonths || t("catalogNone") })}
        />
      </div>
      <p className="text-[15px] text-muted">{t("emptyHint")}</p>
      <TextArea id="note" name="note" label={t("note")} defaultValue={defaults.note} rows={2} maxLength={500} />
      <Toggle id="apply" name="apply" label={t("apply")} hint={applyHint} defaultChecked />
      {state.error && <Notice tone="danger">{state.error}</Notice>}
      {state.ok && state.message && <Notice tone="success">{state.message}</Notice>}
      <div className="space-y-3">
        <SubmitButton name="intent" value="save">
          {t("save")}
        </SubmitButton>
        {canReset && (
          <SubmitButton name="intent" value="reset" variant="secondary">
            {t("reset")}
          </SubmitButton>
        )}
      </div>
    </ServerForm>
  );
}
