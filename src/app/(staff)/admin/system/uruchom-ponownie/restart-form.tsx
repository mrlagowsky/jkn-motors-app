"use client";

import { useTranslations } from "next-intl";
import { ButtonLink, SubmitButton } from "@/components/ui/button";
import { Notice } from "@/components/ui/layout";
import { ServerForm, useServerForm } from "@/components/ui/server-form";
import { restartAppAction } from "../actions";

/**
 * The confirmation itself. After the request the page is not refreshed: the
 * app is restarting and answers with the maintenance page for a moment.
 */
export function RestartForm() {
  const t = useTranslations("admin.system.restart");
  const { state, formProps } = useServerForm(restartAppAction, { resetOnSuccess: false });

  if (state.ok) {
    return (
      <div className="space-y-4">
        <Notice tone="success">{state.message}</Notice>
        <ButtonLink href="/admin/system" variant="secondary" block>
          {t("back")}
        </ButtonLink>
      </div>
    );
  }
  return (
    <ServerForm form={formProps} className="space-y-3">
      {state.error && <Notice tone="danger">{state.error}</Notice>}
      <SubmitButton variant="danger">{t("confirm")}</SubmitButton>
      <ButtonLink href="/admin/system" variant="ghost" block>
        {t("cancel")}
      </ButtonLink>
    </ServerForm>
  );
}
