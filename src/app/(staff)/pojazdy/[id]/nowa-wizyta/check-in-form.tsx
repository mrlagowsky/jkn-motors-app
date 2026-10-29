"use client";

import { useTranslations } from "next-intl";
import { SubmitButton } from "@/components/ui/button";
import { Checkbox, Field, Select, TextArea } from "@/components/ui/field";
import { Notice } from "@/components/ui/layout";
import { ServerForm, useServerForm } from "@/components/ui/server-form";
import { checkInAction } from "../actions";

/** Check-in (spec §4) or, with `backfill`, a past record. */
export function CheckInForm({
  vehicleId,
  staff,
  intakeItems,
  backfill,
  defaultUnit,
  meId,
  booking,
}: {
  vehicleId: string;
  staff: { id: string; firstName: string; lastName: string }[];
  intakeItems: string[];
  backfill: boolean;
  defaultUnit: "km" | "mi";
  meId: string;
  /** Arriving for a booking (phase 3): marked as arrived, its "what" pre-filled. */
  booking?: { id: string; what: string; when: string } | null;
}) {
  const t = useTranslations("checkIn");
  const tl = useTranslations("labels");
  const tv = useTranslations("vehicleForm");
  const { state, formProps } = useServerForm(checkInAction);
  const f = state.fieldErrors ?? {};
  return (
    <ServerForm form={formProps} className="space-y-6">
      {state.error && <Notice tone="danger">{state.error}</Notice>}
      <input type="hidden" name="vehicleId" value={vehicleId} />
      {backfill && <input type="hidden" name="backfill" value="1" />}
      {booking && !backfill && (
        <>
          <input type="hidden" name="appointmentId" value={booking.id} />
          <Notice tone="info">{t("fromBooking", { when: booking.when })}</Notice>
        </>
      )}
      {backfill && (
        <>
          <Notice tone="info">{t("backfillLead")}</Notice>
          <Field id="backfillDate" name="backfillDate" type="date" label={t("backfillDate")} error={f.backfillDate} />
          <Field id="externalWorkshop" name="externalWorkshop" label={t("externalWorkshop")} />
        </>
      )}
      <div className="grid grid-cols-[1fr_auto] gap-2">
        <Field id="mileage" name="mileage" inputMode="numeric" label={backfill ? t("backfillMileage") : t("mileage")} error={f.mileage} autoFocus={!backfill} />
        <Select id="unit" name="unit" label={tv("unit")} defaultValue={defaultUnit}>
          <option value="km">{tl("km")}</option>
          <option value="mi">{tl("mi")}</option>
        </Select>
      </div>
      <TextArea id="customerRequest" name="customerRequest" label={t("customerRequest")} hint={t("customerRequestHint")} rows={3} defaultValue={booking && !backfill ? booking.what : undefined} />
      {!backfill && (
        <>
          <Field id="eta" name="eta" type="date" label={t("eta")} error={f.eta} />
          <fieldset>
            <legend className="label mb-1 text-muted">{t("assigned")}</legend>
            <div className="grid sm:grid-cols-2">
              {staff.map((s) => (
                <Checkbox key={s.id} id={`assigned-${s.id}`} name="assigned" value={s.id} label={`${s.firstName} ${s.lastName}`.trim()} defaultChecked={s.id === meId} />
              ))}
            </div>
          </fieldset>
          <fieldset className="rounded-card border border-line p-4">
            <legend className="label px-1 text-muted">{t("intake")}</legend>
            <p className="mb-1 text-[15px] text-muted">{t("intakeHint")}</p>
            {intakeItems.map((item) => (
              <Checkbox key={item} id={`intake-${item}`} name="intake" value={item} label={item} />
            ))}
          </fieldset>
        </>
      )}
      <SubmitButton>{backfill ? t("backfillSubmit") : t("submit")}</SubmitButton>
    </ServerForm>
  );
}
