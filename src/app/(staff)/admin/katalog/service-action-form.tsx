import { getTranslations } from "next-intl/server";
import { ActionForm } from "@/components/ui/action-form";
import { Field, Select, TextArea, Toggle } from "@/components/ui/field";
import type { serviceActions, serviceCategories } from "@/server/db/schema";
import { reminderTemplateKeys } from "@/server/catalog/service";
import { ITEM_KINDS } from "@/server/visits/items";
import { saveServiceActionAction } from "./actions";

/** Create/edit form for one catalogue action (spec §9). */
export async function ServiceActionForm({
  action,
  categories,
}: {
  action: typeof serviceActions.$inferSelect | null;
  categories: (typeof serviceCategories.$inferSelect)[];
}) {
  const t = await getTranslations("admin.catalog");
  const tl = await getTranslations("labels");
  return (
    <ActionForm action={saveServiceActionAction} submitLabel={t("save")} variant="primary">
      {action && <input type="hidden" name="id" value={action.id} />}
      <Field id="namePl" name="namePl" label={t("name")} defaultValue={action?.namePl ?? ""} />
      <div className="grid gap-4 sm:grid-cols-2">
        <Select id="categoryId" name="categoryId" label={t("category")} defaultValue={action?.categoryId ?? categories[0]?.id}>
          {categories.map((c) => (
            <option key={c.id} value={c.id}>{c.name}</option>
          ))}
        </Select>
        <Select id="defaultKind" name="defaultKind" label={t("defaultKind")} defaultValue={action?.defaultKind ?? "other"}>
          {ITEM_KINDS.map((k) => (
            <option key={k} value={k}>{tl(`kinds.${k}`)}</option>
          ))}
        </Select>
      </div>
      <fieldset className="space-y-3">
        <legend className="label mb-1 text-muted">{t("interval")}</legend>
        <p className="text-[15px] text-muted">{t("intervalHint")}</p>
        <div className="grid grid-cols-2 gap-3">
          <Field id="intervalMonths" name="intervalMonths" inputMode="numeric" label={t("intervalMonths")} defaultValue={action?.intervalMonths?.toString() ?? ""} />
          <Field id="intervalKm" name="intervalKm" inputMode="numeric" label={t("intervalKm")} defaultValue={action?.intervalKm?.toString() ?? ""} />
        </div>
      </fieldset>
      <fieldset className="space-y-3">
        <legend className="label mb-1 text-muted">{t("seasonTitle")}</legend>
        <p className="text-[15px] text-muted">{t("seasonHint")}</p>
        <div className="grid grid-cols-2 gap-3">
          <Field id="seasonStart" name="seasonStart" placeholder="MM-DD" label={t("seasonStart")} defaultValue={action?.seasonStart ?? ""} />
          <Field id="seasonEnd" name="seasonEnd" placeholder="MM-DD" label={t("seasonEnd")} defaultValue={action?.seasonEnd ?? ""} />
        </div>
      </fieldset>
      <div className="divide-y divide-line rounded-card border border-line px-4">
        <Toggle id="requiresTorque" name="requiresTorque" label={t("requiresTorque")} hint={t("requiresTorqueHint")} defaultChecked={action?.requiresTorque ?? false} />
        <Toggle id="quickAdd" name="quickAdd" label={t("quickAddLabel")} hint={t("quickAddHint")} defaultChecked={action?.quickAdd ?? false} />
      </div>
      <Select id="reminderTemplateKey" name="reminderTemplateKey" label={t("reminderTemplate")} defaultValue={action?.reminderTemplateKey ?? ""}>
        <option value="">{t("reminderTemplateDefault")}</option>
        {reminderTemplateKeys().map((k) => (
          <option key={k} value={k}>{k}</option>
        ))}
      </Select>
      <Field id="whyItMattersPl" name="whyItMattersPl" label={t("whyItMatters")} hint={t("whyItMattersHint")} maxLength={160} defaultValue={action?.whyItMattersPl ?? ""} />
      <TextArea id="notePl" name="notePl" label={t("note")} rows={2} defaultValue={action?.notePl ?? ""} />
    </ActionForm>
  );
}
