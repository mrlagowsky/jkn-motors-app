"use client";

import { useTranslations } from "next-intl";
import { SubmitButton } from "@/components/ui/button";
import { Field, Toggle } from "@/components/ui/field";
import { Notice } from "@/components/ui/layout";
import { ServerForm, useServerForm } from "@/components/ui/server-form";
import { saveBackupConfigAction } from "../actions";

export type BackupConfigFormValues = {
  dir: string;
  keep: number;
  auto: boolean;
  /** The time shown in the field (also when the daily backup is off, so turning it on keeps a sensible time). */
  dailyAt: string;
  mirrorDir: string;
  mirrorKeep: number;
};

/** Kopie zapasowe → Ustawienia kopii. The server checks every folder (src/server/system/backup-config.ts). */
export function BackupConfigForm({ initial }: { initial: BackupConfigFormValues }) {
  const t = useTranslations("admin.system.kopie");
  const { state, formProps } = useServerForm(saveBackupConfigAction);
  const path = { autoComplete: "off", autoCapitalize: "off", spellCheck: false } as const;

  return (
    <ServerForm form={formProps} fieldErrors={state.fieldErrors} className="space-y-5">
      <Field id="backup-dir" name="dir" label={t("fields.dir")} hint={t("fields.dirHint")} defaultValue={initial.dir} {...path} />
      <Field id="backup-keep" name="keep" label={t("fields.keep")} hint={t("fields.keepHint")} inputMode="numeric" defaultValue={String(initial.keep)} />
      <Toggle id="backup-auto" name="auto" label={t("fields.auto")} hint={t("fields.autoHint")} defaultChecked={initial.auto} />
      <Field id="backup-time" name="dailyAt" type="time" label={t("fields.dailyAt")} hint={t("fields.dailyAtHint")} defaultValue={initial.dailyAt} />

      <div className="space-y-5 border-t border-line pt-5">
        <div className="space-y-2">
          <h3 className="heading text-lg">{t("fields.mirrorTitle")}</h3>
          <p className="text-[15px] text-muted">{t("fields.mirrorLead")}</p>
        </div>
        <Field id="backup-mirror-dir" name="mirrorDir" label={t("fields.mirrorDir")} hint={t("fields.mirrorDirHint")} defaultValue={initial.mirrorDir} {...path} />
        <Field
          id="backup-mirror-keep"
          name="mirrorKeep"
          label={t("fields.mirrorKeep")}
          hint={t("fields.keepHint")}
          inputMode="numeric"
          defaultValue={String(initial.mirrorKeep)}
        />
        <Notice tone="info">
          <p className="text-[15px]">{t("fields.systemNote")}</p>
        </Notice>
      </div>

      {state.error && <Notice tone="danger">{state.error}</Notice>}
      {state.ok && state.message && <Notice tone="success">{state.message}</Notice>}
      <SubmitButton variant="secondary">{t("save")}</SubmitButton>
    </ServerForm>
  );
}
