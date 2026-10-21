"use client";

import { useTranslations } from "next-intl";
import { useRef, useState } from "react";
import { SubmitButton } from "@/components/ui/button";
import { Select, TextArea, Toggle } from "@/components/ui/field";
import { Card, Notice } from "@/components/ui/layout";
import { ServerForm, useServerForm } from "@/components/ui/server-form";
import { formatMoney } from "@/lib/format";
import { composeOneToOneSms, ONE_TO_ONE_MAX_PARTS, ONE_TO_ONE_PLACEHOLDERS, smsCost, smsInfo } from "@/lib/sms";
import { sendSmsAction } from "../actions";

type Template = { key: string; label: string; body: string };
type Car = { id: string; label: string; plate: string | null };

/**
 * "Wyślij SMS" (spec §6): template or free text, placeholders, a live
 * counter of characters, parts and cost, the "Bez polskich znaków" toggle,
 * the no-marketing-consent warning and a preview of exactly what is sent.
 */
export function SmsComposer({
  customerId,
  cars,
  templates,
  vars,
  linkSample,
  pricePerPartGrosze,
  keepPolishLettersDefault,
  marketingConsent,
  defaultVehicleId,
}: {
  customerId: string;
  cars: Car[];
  templates: Template[];
  vars: { imię: string; godziny: string | null };
  linkSample: string;
  pricePerPartGrosze: number | null;
  keepPolishLettersDefault: boolean;
  marketingConsent: boolean;
  defaultVehicleId: string | null;
}) {
  const t = useTranslations("customSms");
  const { state, formProps } = useServerForm(sendSmsAction, { resetOnSuccess: false });
  const [templateKey, setTemplateKey] = useState("");
  const [text, setText] = useState("");
  const [vehicleId, setVehicleId] = useState(defaultVehicleId ?? (cars.length === 1 ? cars[0].id : ""));
  const [transliterate, setTransliterate] = useState(!keepPolishLettersDefault);
  const area = useRef<HTMLTextAreaElement>(null);

  const car = cars.find((c) => c.id === vehicleId) ?? null;
  const preview = text.trim() ? composeOneToOneSms(text, { ...vars, pojazd: car?.label ?? null }, { link: linkSample, transliterate }) : "";
  const info = smsInfo(preview);
  const cost = smsCost(info, pricePerPartGrosze);
  const [before, after] = preview.split(linkSample);
  const shortLink = `${linkSample.slice(0, linkSample.lastIndexOf("/") + 1)}…`;

  function pickTemplate(key: string) {
    setTemplateKey(key);
    const tpl = templates.find((x) => x.key === key);
    if (tpl) setText(tpl.body);
  }

  function insert(name: string) {
    const el = area.current;
    const token = `{${name}}`;
    const start = el?.selectionStart ?? text.length;
    const end = el?.selectionEnd ?? text.length;
    setText(text.slice(0, start) + token + text.slice(end));
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(start + token.length, start + token.length);
    });
  }

  return (
    <ServerForm form={formProps} className="space-y-5">
      <input type="hidden" name="id" value={customerId} />
      {!marketingConsent && <Notice tone="warning">{t("noMarketing")}</Notice>}
      {state.error && <Notice tone="danger">{state.error}</Notice>}

      <Select id="templateKey" name="templateKey" label={t("template")} value={templateKey} onChange={(e) => pickTemplate(e.target.value)}>
        <option value="">{t("templateNone")}</option>
        {templates.map((tpl) => (
          <option key={tpl.key} value={tpl.key}>{tpl.label}</option>
        ))}
      </Select>

      {cars.length > 0 && (
        <Select id="vehicleId" name="vehicleId" label={t("vehicle")} value={vehicleId} onChange={(e) => setVehicleId(e.target.value)} error={state.fieldErrors?.vehicleId}>
          <option value="">{t("vehicleNone")}</option>
          {cars.map((c) => (
            <option key={c.id} value={c.id}>{[c.label, c.plate].filter(Boolean).join(" · ")}</option>
          ))}
        </Select>
      )}

      <div>
        <TextArea
          ref={area}
          id="text"
          name="text"
          label={t("text")}
          rows={5}
          value={text}
          onChange={(e) => setText(e.target.value)}
          error={state.fieldErrors?.text}
        />
        <div className="mt-2 flex flex-wrap items-center gap-2" aria-label={t("placeholders")}>
          <span className="text-[15px] text-muted">{t("placeholders")}</span>
          {ONE_TO_ONE_PLACEHOLDERS.map((p) => (
            <button key={p} type="button" onClick={() => insert(p)} className="min-h-10 rounded-full border border-line px-3 text-[15px] hover:border-muted">
              {`{${p}}`}
            </button>
          ))}
        </div>
      </div>

      <div className="rounded-card border border-line p-4">
        <Toggle id="transliterate" name="transliterate" label={t("transliterate")} hint={t("transliterateHint")} checked={transliterate} onChange={(e) => setTransliterate(e.target.checked)} />
      </div>

      <Card>
        <p className="label mb-2 text-muted">{t("preview")}</p>
        {preview ? (
          <p className="whitespace-pre-line break-words" data-testid="sms-preview">
            {before}
            {after !== undefined && <span className="text-muted underline underline-offset-4">{shortLink}</span>}
            {after}
          </p>
        ) : (
          <p className="text-muted">{t("previewEmpty")}</p>
        )}
        <p className={`mt-3 text-[15px] ${info.parts > ONE_TO_ONE_MAX_PARTS ? "text-danger" : "text-muted"}`} data-testid="sms-counter" aria-live="polite">
          {t("counter", { units: info.units, parts: info.parts })} · {info.encoding === "ucs2" ? t("encodingUcs2") : t("encodingGsm")}
        </p>
        <p className="text-[15px] text-muted">{cost != null ? t("cost", { amount: formatMoney(cost) }) : t("costUnknown")}</p>
        {text.trim() && !text.includes("{link_do_auta}") && <p className="mt-2 text-[15px] text-muted">{t("linkAppended")}</p>}
        {car === null && text.includes("{pojazd}") && <p className="mt-2 text-[15px] text-warning">{t("pickVehicle")}</p>}
      </Card>

      <SubmitButton disabled={!text.trim() || info.parts > ONE_TO_ONE_MAX_PARTS}>{t("send")}</SubmitButton>
    </ServerForm>
  );
}
