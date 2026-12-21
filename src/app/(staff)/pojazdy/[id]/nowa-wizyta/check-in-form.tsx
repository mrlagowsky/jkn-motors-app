"use client";

import type { Route } from "next";
import { useTranslations } from "next-intl";
import { useRef, useState, type FormEvent, type ReactNode } from "react";
import { IntakeProtocolFields } from "@/components/staff/intake-protocol-fields";
import { ActionBar } from "@/components/ui/action-bar";
import { ButtonLink, SubmitButton } from "@/components/ui/button";
import { Checkbox, Field, GroupError, Select, TextArea } from "@/components/ui/field";
import { ChevronRightIcon } from "@/components/ui/icons";
import { Notice } from "@/components/ui/layout";
import { ServerForm, useServerForm } from "@/components/ui/server-form";
import { checkInAction } from "../actions";

/**
 * Live check-in (spec §4). Historic entries: backfill-form.tsx.
 *
 * Built so a failed tap never looks like nothing happened on a phone: the
 * one "Przyjmij auto" button sits in a bar above the bottom navigation with
 * the error right next to it, an empty mileage is caught before sending
 * (focused, in view), and the rarely changed parts (who works on it, the R7
 * checklist) are folded away. In the workshop view there is no ETA and no
 * staff list: the car is assigned to whoever checks it in.
 */
export function CheckInForm({
  vehicleId,
  staff,
  intakeItems,
  defaultUnit,
  meId,
  workshop = false,
  lastReading = null,
  booking,
  protocol,
}: {
  vehicleId: string;
  /** Colleagues by first name (empty in the workshop view). */
  staff: { id: string; label: string }[];
  intakeItems: string[];
  defaultUnit: "km" | "mi";
  meId: string;
  workshop?: boolean;
  /** "Ostatni odczyt: 152 000 km · 12.03.2026" */
  lastReading?: string | null;
  /** Arriving for a booking (today's, a missed one, an early arrival, or opened from the Terminarz) or a
   *  date confirmed on a request: marked as arrived. */
  booking?: { kind: "appointment" | "request"; id: string; what: string; when: string } | null;
  /** Wash price hints for the intake protocol. */
  protocol: { washFromGrosze: number | null; washFreeAboveGrosze: number | null };
}) {
  const t = useTranslations("checkIn");
  const tl = useTranslations("labels");
  const tv = useTranslations("vehicleForm");
  const te = useTranslations("errors");
  const { state, formProps } = useServerForm(checkInAction);
  const f = state.fieldErrors ?? {};
  const mileageRef = useRef<HTMLInputElement>(null);
  const [mileageError, setMileageError] = useState<string | null>(null);
  const [assigned, setAssigned] = useState<string[]>(() => (staff.some((s) => s.id === meId) ? [meId] : []));
  const [intakeChecked, setIntakeChecked] = useState(0);
  const activeVisitId = state.data?.activeVisitId;
  const error = mileageError ?? state.error;

  const assignedNames = assigned.length
    ? assigned.map((id) => (id === meId ? t("assignedMe") : (staff.find((s) => s.id === id)?.label ?? ""))).filter(Boolean).join(", ")
    : t("assignedNobody");

  function checkMileage(e: FormEvent<HTMLFormElement>) {
    const input = mileageRef.current;
    if (!input || input.value.trim()) return;
    e.preventDefault();
    setMileageError(te("mileage_required"));
    input.scrollIntoView({ block: "center" });
    input.focus({ preventScroll: true });
  }

  return (
    <ServerForm form={formProps} fieldErrors={f} onSubmit={checkMileage} className="space-y-6">
      <input type="hidden" name="vehicleId" value={vehicleId} />
      {booking && (
        <div className="space-y-1">
          <input type="hidden" name={booking.kind === "request" ? "requestId" : "appointmentId"} value={booking.id} />
          <Notice tone="info">{t("fromBooking", { when: booking.when })}</Notice>
          <Checkbox id="noBooking" name="noBooking" value="1" label={t("noBooking")} aria-describedby="noBooking-hint" />
          <p id="noBooking-hint" className="text-[13px] text-muted">{t("noBookingHint")}</p>
        </div>
      )}
      <div className="grid grid-cols-[1fr_auto] gap-2">
        <Field
          ref={mileageRef}
          id="mileage"
          name="mileage"
          inputMode="numeric"
          autoComplete="off"
          label={t("mileage")}
          hint={lastReading ?? t("mileageFormatHint")}
          error={mileageError ?? f.mileage}
          onChange={() => setMileageError(null)}
          autoFocus
        />
        <Select id="unit" name="unit" label={tv("unit")} defaultValue={defaultUnit}>
          <option value="km">{tl("km")}</option>
          <option value="mi">{tl("mi")}</option>
        </Select>
      </div>
      <TextArea id="customerRequest" name="customerRequest" label={t("customerRequest")} hint={t("customerRequestHint")} rows={3} defaultValue={booking ? booking.what : undefined} />
      {workshop ? (
        <input type="hidden" name="assigned" value={meId} />
      ) : (
        <>
          <Field id="eta" name="eta" type="date" label={t("eta")} error={f.eta} />
          {staff.length > 0 && (
            <Folded label={t("assigned")} value={assignedNames}>
              <fieldset>
                <legend className="sr-only">{t("assigned")}</legend>
                <div className="grid sm:grid-cols-2">
                  {staff.map((s) => (
                    <Checkbox
                      key={s.id}
                      id={`assigned-${s.id}`}
                      name="assigned"
                      value={s.id}
                      label={s.id === meId ? `${s.label} (${t("assignedMe")})` : s.label}
                      checked={assigned.includes(s.id)}
                      onChange={(e) => {
                        const on = e.currentTarget.checked;
                        setAssigned((list) => (on ? [...list, s.id] : list.filter((x) => x !== s.id)));
                      }}
                    />
                  ))}
                </div>
                <GroupError name="assigned" />
              </fieldset>
            </Folded>
          )}
        </>
      )}
      {/* Asked at every check-in (owner's feedback 15.12.2026); also editable later on the zlecenie and printable. */}
      <fieldset className="rounded-card border border-line bg-bg2 px-4 pt-3 pb-4">
        <legend className="label px-1 text-muted">{t("protocol")}</legend>
        <p className="mb-2 text-[15px] text-muted">{t("protocolHint")}</p>
        <IntakeProtocolFields washFromGrosze={protocol.washFromGrosze} washFreeAboveGrosze={protocol.washFreeAboveGrosze} />
      </fieldset>
      {intakeItems.length > 0 && (
        <Folded label={t("intake")} value={t("intakeSummary", { checked: intakeChecked, total: intakeItems.length })}>
          <fieldset onChange={(e) => setIntakeChecked(e.currentTarget.querySelectorAll("input:checked").length)}>
            <legend className="sr-only">{t("intake")}</legend>
            <p className="mb-1 text-[15px] text-muted">{t("intakeHint")}</p>
            {intakeItems.map((item) => (
              <Checkbox key={item} id={`intake-${item}`} name="intake" value={item} label={item} />
            ))}
          </fieldset>
        </Folded>
      )}

      {/* The one submit button, right on top of the bottom navigation, with the error next to it. */}
      <ActionBar>
        {error && (
          <p role="alert" data-form-error className="text-[15px] font-semibold text-danger">
            {error}
          </p>
        )}
        {activeVisitId && (
          <ButtonLink href={`/wizyty/${activeVisitId}` as Route} variant="secondary" block>
            {t("openActive")}
          </ButtonLink>
        )}
        <SubmitButton>{t("submit")}</SubmitButton>
      </ActionBar>
    </ServerForm>
  );
}

/** A folded section: its label and current value on one 48 px row, the inputs inside. */
function Folded({ label, value, children }: { label: string; value: string; children: ReactNode }) {
  return (
    <details className="group rounded-card border border-line bg-bg2">
      <summary className="flex min-h-touch cursor-pointer list-none items-center justify-between gap-3 px-4 py-3 [&::-webkit-details-marker]:hidden">
        <span className="min-w-0">
          <span className="label block text-muted">{label}</span>
          <span className="block truncate font-semibold">{value}</span>
        </span>
        <ChevronRightIcon className="h-4 w-4 shrink-0 text-muted transition-transform duration-200 group-open:rotate-90" />
      </summary>
      <div className="jkn-pop border-t border-line px-4 pt-2 pb-3">{children}</div>
    </details>
  );
}
