"use client";

import Link from "next/link";
import type { Route } from "next";
import { useTranslations } from "next-intl";
import { Fragment, useEffect, useState, useTransition } from "react";
import { LiveSearch } from "@/components/staff/live-search";
import { VehicleFields } from "@/components/staff/vehicle-fields";
import { Button, ButtonLink, SubmitButton } from "@/components/ui/button";
import { Checkbox, Field, Select, TextArea, Toggle } from "@/components/ui/field";
import { Notice } from "@/components/ui/layout";
import { ServerForm, useServerForm } from "@/components/ui/server-form";
import { onActionError } from "@/lib/action-errors";
import { CONSENTS_SHOWN, CUSTOMER_TOGGLES } from "@/lib/consents";
import { formatPhone } from "@/lib/identity";
import type { SearchResult, VehicleSearchRow } from "@/server/search/service";
import { ownerlessVinAction } from "../pojazdy/[id]/wlasciciel/actions";
import { duplicatesAction } from "../szukaj/actions";
import { createCustomerFlowAction } from "./actions";

/** An existing car without an owner that becomes the new customer's first car. */
export type AttachCar = { id: string; label: string };

/**
 * The VIN typed on the car step belongs to a car without an owner (owner feedback
 * 26.11.2026): open it, or (admin) make it this customer's first car.
 */
function OwnerlessMatch({ car, isAdmin, onAttach }: { car: VehicleSearchRow; isAdmin: boolean; onAttach: () => void }) {
  const t = useTranslations("vehicleOwner");
  const label = [`${car.make} ${car.model}`, car.plate].filter(Boolean).join(" · ");
  return (
    <Notice tone="warning">
      <p className="font-bold">{t("vinOwnerless", { car: label })}</p>
      {!isAdmin && <p className="mt-1 text-[15px]">{t("attachAdminOnly")}</p>}
      <div className="mt-3 grid gap-3 sm:grid-cols-2">
        {isAdmin && (
          <Button type="button" onClick={onAttach}>
            {t("attachThis")}
          </Button>
        )}
        <ButtonLink href={`/pojazdy/${car.id}` as Route} variant="secondary">
          {t("openCar")}
        </ButtonLink>
      </div>
    </Notice>
  );
}

const STEPS = ["search", "customer", "vehicle", "consents"] as const;
type Step = (typeof STEPS)[number];
const CUSTOMER_FIELDS = ["firstName", "lastName", "phone", "email", "companyName", "nip"];
const VEHICLE_FIELDS = ["vin", "make", "model", "modelYear", "mileage", "colourHex", "inspectionValidUntil"];

function Duplicates({ list }: { list: SearchResult[] }) {
  const t = useTranslations("newCustomer");
  if (list.length === 0) return null;
  return (
    <Notice tone="warning">
      <p className="font-bold">{t("mayExist")}</p>
      <ul className="mt-2 space-y-1">
        {list.map((d) => (
          <li key={d.id} className="flex items-center justify-between gap-3">
            <span>
              {d.firstName} {d.lastName}
              {d.phone ? ` · ${formatPhone(d.phone)}` : ""}
            </span>
            <Link href={`/klienci/${d.id}` as Route} className="font-bold underline underline-offset-4">
              {t("open")}
            </Link>
          </li>
        ))}
      </ul>
    </Notice>
  );
}

/**
 * New customer on the employee's phone in under 3 minutes (spec §3):
 * search first → details → first car → consents by the customer → save.
 * All steps live in one form so nothing typed is lost between steps. The
 * submit buttons exist only on the consents step, so Enter in an earlier
 * field can't save the customer past it.
 */
export function NewCustomerFlow({
  canVip,
  isAdmin = false,
  attachCar = null,
  suggestions,
  privacyNotice,
  contactEmail,
}: {
  canVip: boolean;
  isAdmin?: boolean;
  /** "Nowy klient z tym autem" (/nowy-klient?auto=…): the car step is this car. */
  attachCar?: AttachCar | null;
  suggestions: { makes: string[]; models: { make: string; model: string }[] };
  /** null until the admin enters it (Ustawienia → Teksty prawne). */
  privacyNotice: string | null;
  contactEmail: string;
}) {
  const t = useTranslations("newCustomer");
  const tf = useTranslations("staff.newCustomer");
  const tc = useTranslations("consents");
  const ta = useTranslations("activation");
  // Success replaces the form with the summary, so no reset.
  const { state, formProps } = useServerForm(createCustomerFlowAction, { resetOnSuccess: false });
  const [step, setStep] = useState<Step>("search");
  const [type, setType] = useState("private");
  const [vip, setVip] = useState(false);
  const [skipVehicle, setSkipVehicle] = useState(false);
  const [dupes, setDupes] = useState<SearchResult[]>([]);
  const [, startDupes] = useTransition();
  const [attach, setAttach] = useState<AttachCar | null>(attachCar);
  const [ownerlessMatch, setOwnerlessMatch] = useState<VehicleSearchRow | null>(null);
  const to = useTranslations("vehicleOwner");
  const f = state.fieldErrors ?? {};

  // Jump to the step holding the first server-side error.
  useEffect(() => {
    if (!state.fieldErrors) return;
    const keys = Object.keys(state.fieldErrors);
    const target: Step | null = keys.some((k) => CUSTOMER_FIELDS.includes(k))
      ? "customer"
      : keys.some((k) => VEHICLE_FIELDS.includes(k))
        ? "vehicle"
        : keys.includes("consents")
          ? "consents"
          : null;
    if (target) {
      const id = window.setTimeout(() => setStep(target), 0);
      return () => window.clearTimeout(id);
    }
  }, [state]);

  function checkDupes(field: "phone" | "email" | "vin", value: string) {
    if (field === "vin") setOwnerlessMatch(null);
    if (!value.trim()) return;
    // A failure on the way (no signal, an update) only skips the hint: never replace
    // the page with the error screen and lose what was typed.
    startDupes(async () => {
      const r = await duplicatesAction({ [field]: value }).catch(onActionError);
      if (r) setDupes(r);
    });
    // A VIN of a car already here without an owner: offer it instead of a duplicate.
    if (field === "vin")
      startDupes(async () => {
        const r = await ownerlessVinAction(value).catch(onActionError);
        if (r !== null) setOwnerlessMatch(r);
      });
  }

  if (state.ok && state.data) {
    return (
      <div className="space-y-5">
        <Notice tone="success">
          <p className="font-bold">{t("doneTitle")}</p>
          <p>{state.message}</p>
        </Notice>
        {state.data.vinWarning && <Notice tone="warning">{t("vinWarning")}</Notice>}
        {state.data.vehicleId && (
          <ButtonLink href={`/pojazdy/${state.data.vehicleId}/nowa-wizyta` as Route} block>
            {t("startVisit")}
          </ButtonLink>
        )}
        <ButtonLink href={`/klienci/${state.data.customerId}` as Route} variant="secondary" block>
          {t("openCustomer")}
        </ButtonLink>
      </div>
    );
  }

  const idx = STEPS.indexOf(step);
  return (
    <ServerForm form={formProps} className="space-y-6">
      <ol className="flex gap-2" aria-label="Kroki">
        {STEPS.map((s, i) => (
          <li key={s} className={`flex-1 border-t-[3px] pt-2 text-[12px] font-bold uppercase tracking-wider ${i <= idx ? "border-red text-ink" : "border-line text-muted"}`} aria-current={i === idx ? "step" : undefined}>
            {t(`steps.${s}`)}
          </li>
        ))}
      </ol>
      {state.error && (
        <Notice tone="danger">
          {state.error}
          {state.data?.stepUp && (
            // A new tab keeps everything typed here; then save again.
            <a href="/zespol/potwierdz?next=%2Fszukaj" target="_blank" rel="noopener" className="mt-2 flex min-h-touch items-center font-semibold underline underline-offset-4">
              {to("stepUpLink")}
            </a>
          )}
        </Notice>
      )}
      {attach && step === "search" && <Notice tone="info">{to("attachedCar", { car: attach.label })}</Notice>}

      <div hidden={step !== "search"} className="space-y-4">
        {/* Staff only: the phone goes to the customer on the consents step. */}
        {!privacyNotice && <Notice tone="warning">{t("noticeMissingStaff")}</Notice>}
        <p className="text-muted">{t("searchLead")}</p>
        <LiveSearch autoFocus />
        <Button type="button" block onClick={() => setStep("customer")}>
          {t("startNew")}
        </Button>
      </div>

      <div hidden={step !== "customer"} className="space-y-5">
        <div className="grid gap-5 sm:grid-cols-2">
          <Field id="c_firstName" name="c_firstName" label={tf("firstName")} autoComplete="off" error={f.firstName} />
          <Field id="c_lastName" name="c_lastName" label={tf("lastName")} autoComplete="off" error={f.lastName} />
        </div>
        <Field id="c_phone" name="c_phone" type="tel" inputMode="tel" label={tf("phone")} hint={tf("phoneHint")} error={f.phone} onBlur={(e) => checkDupes("phone", e.target.value)} />
        <Field id="c_email" name="c_email" type="email" inputMode="email" autoCapitalize="none" label={tf("email")} hint={tf("emailHint")} error={f.email} onBlur={(e) => checkDupes("email", e.target.value)} />
        <Duplicates list={dupes} />
        <fieldset>
          <legend className="label mb-2 text-muted">{tf("type")}</legend>
          <div className="grid grid-cols-2 gap-3">
            {(["private", "company"] as const).map((v) => (
              <label key={v} className={`flex min-h-touch cursor-pointer items-center justify-center rounded-full border font-semibold ${type === v ? "border-red bg-red/15" : "border-line"}`}>
                <input type="radio" name="c_type" value={v} checked={type === v} onChange={() => setType(v)} className="sr-only" />
                {tf(v)}
              </label>
            ))}
          </div>
        </fieldset>
        {type === "company" && (
          <div className="grid gap-5 sm:grid-cols-2">
            <Field id="c_companyName" name="c_companyName" label={tf("companyName")} error={f.companyName} />
            <Field id="c_nip" name="c_nip" label={tf("nip")} inputMode="numeric" error={f.nip} />
          </div>
        )}
        <Select id="c_preferredChannel" name="c_preferredChannel" label={tf("preferredChannel")} defaultValue="">
          <option value="">{tf("channelNone")}</option>
          <option value="sms">{tf("channelSms")}</option>
          <option value="email">{tf("channelEmail")}</option>
          <option value="phone">{tf("channelPhone")}</option>
        </Select>
        <TextArea id="c_staffNotes" name="c_staffNotes" label={tf("staffNotes")} rows={2} />
        {canVip && (
          <div className="rounded-card border border-line p-4">
            <Toggle id="c_vip" name="c_vip" label={t("vip")} checked={vip} onChange={(e) => setVip(e.target.checked)} />
            {vip && <Field id="c_vipNote" name="c_vipNote" label={t("vipNote")} />}
          </div>
        )}
        <div className="grid grid-cols-2 gap-3">
          <Button type="button" variant="secondary" onClick={() => setStep("search")}>{t("back")}</Button>
          <Button type="button" onClick={() => setStep("vehicle")}>{t("next")}</Button>
        </div>
      </div>

      <div hidden={step !== "vehicle"} className="space-y-5">
        <p className="text-muted">{t("vehicleLead")}</p>
        {attach ? (
          // An existing car without an owner: no car fields, it comes with its history.
          <Notice tone="success">
            <input type="hidden" name="attachVehicleId" value={attach.id} />
            <p className="font-bold">{to("attachedCar", { car: attach.label })}</p>
            <Button type="button" variant="secondary" block className="mt-3" onClick={() => setAttach(null)}>
              {to("attachCancel")}
            </Button>
          </Notice>
        ) : (
          <>
            <Checkbox id="skip_vehicle" name="skip_vehicle" label={t("skipVehicle")} checked={skipVehicle} onChange={(e) => setSkipVehicle(e.target.checked)} />
            {!skipVehicle && (
              <div onBlur={(e) => (e.target as HTMLInputElement).name === "v_vin" && checkDupes("vin", (e.target as HTMLInputElement).value)}>
                <VehicleFields suggestions={suggestions} errors={f} />
              </div>
            )}
            {!skipVehicle && ownerlessMatch && (
              <OwnerlessMatch
                car={ownerlessMatch}
                isAdmin={isAdmin}
                onAttach={() => {
                  setAttach({ id: ownerlessMatch.id, label: [`${ownerlessMatch.make} ${ownerlessMatch.model}`, ownerlessMatch.plate].filter(Boolean).join(" · ") });
                  setOwnerlessMatch(null);
                }}
              />
            )}
          </>
        )}
        <Duplicates list={dupes} />
        <div className="grid grid-cols-2 gap-3">
          <Button type="button" variant="secondary" onClick={() => setStep("customer")}>{t("back")}</Button>
          <Button type="button" onClick={() => setStep("consents")}>{t("next")}</Button>
        </div>
      </div>

      <div hidden={step !== "consents"} className="space-y-5">
        <Notice tone="info">{t("consentsLead")}</Notice>
        <p className="whitespace-pre-line text-[15px] text-muted">{privacyNotice ?? ta("noticeMissing", { email: contactEmail })}</p>
        <div className="divide-y divide-line">
          {CUSTOMER_TOGGLES.map((key) => (
            <Fragment key={key}>
              <input type="hidden" name={CONSENTS_SHOWN} value={key} />
              <Toggle id={`consent_${key}`} name={`consent_${key}`} label={tc(`${key}.label`)} hint={tc(`${key}.hint`)} />
            </Fragment>
          ))}
        </div>
        {f.consents && <Notice tone="danger">{f.consents}</Notice>}
        {/* The pressed button's name/value travels with the form data. Rendered on this step only:
            a form without a submit button can't be sent with Enter from the earlier steps' fields. */}
        {step === "consents" && (
          <>
            <SubmitButton name="consents_given" value="1">{`${t("confirmConsents")} · ${t("save")}`}</SubmitButton>
            <SubmitButton variant="secondary" name="consents_given" value="0">
              {t("skipConsents")}
            </SubmitButton>
          </>
        )}
        <Button type="button" variant="ghost" block onClick={() => setStep("vehicle")}>{t("back")}</Button>
      </div>
    </ServerForm>
  );
}
