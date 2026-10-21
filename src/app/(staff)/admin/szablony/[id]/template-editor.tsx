"use client";

import { useTranslations } from "next-intl";
import { useRef, useState } from "react";
import { SubmitButton } from "@/components/ui/button";
import { Field, TextArea, Toggle } from "@/components/ui/field";
import { Card, Notice } from "@/components/ui/layout";
import { ServerForm, useServerForm } from "@/components/ui/server-form";
import { smsInfo } from "@/lib/sms";
import { checkTemplate, previewTemplate } from "@/lib/template-check";
import { saveTemplateAction } from "../actions";

/** Edit one template with a live preview on sample data and placeholder checks (spec §9). */
export function TemplateEditor({
  id,
  channel,
  initial,
  rules,
}: {
  id: string;
  channel: "sms" | "email" | "push";
  initial: { subject: string | null; body: string; active: boolean };
  rules: { allowed: string[]; oneToOne: boolean; hasSubject: boolean; canDeactivate: boolean };
}) {
  const t = useTranslations("admin.templates");
  const { state, formProps } = useServerForm(saveTemplateAction, { resetOnSuccess: false });
  const [subject, setSubject] = useState(initial.subject ?? "");
  const [body, setBody] = useState(initial.body);
  const area = useRef<HTMLTextAreaElement>(null);

  const check = checkTemplate({ channel, allowed: rules.allowed, oneToOne: rules.oneToOne, subject: rules.hasSubject ? subject : null, body });
  const preview = previewTemplate(rules.hasSubject ? subject : null, body);
  const info = channel === "sms" ? smsInfo(preview.body) : null;

  function insert(name: string) {
    const el = area.current;
    const token = `{${name}}`;
    const start = el?.selectionStart ?? body.length;
    const end = el?.selectionEnd ?? body.length;
    setBody(body.slice(0, start) + token + body.slice(end));
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(start + token.length, start + token.length);
    });
  }

  return (
    <ServerForm form={formProps} className="space-y-5">
      <input type="hidden" name="id" value={id} />
      {state.error && <Notice tone="danger">{state.error}</Notice>}
      {rules.hasSubject && (
        <Field id="subject" name="subject" label={t("subject")} value={subject} onChange={(e) => setSubject(e.target.value)} error={state.fieldErrors?.subject} />
      )}
      <div>
        <TextArea ref={area} id="bodyPl" name="bodyPl" label={t("body")} rows={channel === "email" ? 8 : 4} value={body} onChange={(e) => setBody(e.target.value)} error={state.fieldErrors?.bodyPl} />
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <span className="text-[15px] text-muted">{t("placeholders")}</span>
          {rules.allowed.map((p) => (
            <button key={p} type="button" onClick={() => insert(p)} className="min-h-10 rounded-full border border-line px-3 text-[15px] hover:border-muted">
              {`{${p}}`}
            </button>
          ))}
        </div>
        <p className="mt-2 text-[15px] text-muted">{t("segmentHint")}</p>
      </div>

      <div aria-live="polite" className="space-y-2">
        {check.unknown.length > 0 && <Notice tone="danger">{t("checkUnknown", { list: check.unknown.map((p) => `{${p}}`).join(", ") })}</Notice>}
        {check.missingRequired.length > 0 && <Notice tone="danger">{t("checkRequired", { list: check.missingRequired.map((p) => `{${p}}`).join(", ") })}</Notice>}
        {check.unbalanced && <Notice tone="danger">{t("checkUnbalanced")}</Notice>}
        {check.missingOptional.length > 0 && <Notice tone="warning">{t("checkOptional", { list: check.missingOptional.map((p) => `{${p}}`).join(", ") })}</Notice>}
      </div>

      <Card>
        <p className="label mb-2 text-muted">{t("preview")}</p>
        {preview.subject && <p className="mb-2 font-bold">{preview.subject}</p>}
        <p className="whitespace-pre-line break-words">{preview.body}</p>
        {info && (
          <p className="mt-3 text-[15px] text-muted">
            {t("smsParts", { parts: info.parts, chars: info.units })} · {info.encoding === "ucs2" ? t("ucs2") : t("gsm7")}
          </p>
        )}
      </Card>

      {rules.canDeactivate ? (
        <Toggle id="active" name="active" label={t("active")} hint={t("activeHint")} defaultChecked={initial.active} />
      ) : (
        <>
          <input type="hidden" name="active" value="on" />
          <p className="text-[15px] text-muted">{t("alwaysActive")}</p>
        </>
      )}
      <SubmitButton disabled={!check.ok}>{t("save")}</SubmitButton>
    </ServerForm>
  );
}
