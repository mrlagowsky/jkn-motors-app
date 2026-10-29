import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { ActionForm } from "@/components/ui/action-form";
import { Field, Select, Toggle } from "@/components/ui/field";
import { Card, Collapsible, Page, ScreenHeader } from "@/components/ui/layout";
import { requireAdmin } from "@/server/auth/next";
import { listBays } from "@/server/booking/service";
import { saveBayAction } from "./actions";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("booking");
  return { title: t("baysTitle") };
}

/**
 * Stanowiska (US-S08): the lifts and the bodywork bay online booking counts
 * on. A bay switched off is no longer offered; its bookings stay.
 */
export default async function BaysPage() {
  await requireAdmin();
  const t = await getTranslations("booking");
  const bays = await listBays();

  const fields = (b?: (typeof bays)[number]) => {
    const key = b?.id ?? "new";
    return (
      <>
        {b && <input type="hidden" name="id" value={b.id} />}
        <div className="grid gap-3 sm:grid-cols-[1fr_auto_6rem]">
          <Field id={`name-${key}`} name="name" label={t("bayName")} defaultValue={b?.name ?? ""} />
          <Select id={`type-${key}`} name="type" label={t("bayType")} defaultValue={b?.type ?? "mechanical"}>
            <option value="mechanical">{t("bayType_mechanical")}</option>
            <option value="bodywork">{t("bayType_bodywork")}</option>
          </Select>
          <Field id={`order-${key}`} name="sortOrder" inputMode="numeric" label={t("bayOrder")} defaultValue={String(b?.sortOrder ?? bays.length + 1)} />
        </div>
        <Toggle id={`active-${key}`} name="active" label={t("bayActive")} defaultChecked={b?.active ?? true} />
      </>
    );
  };

  return (
    <Page narrow>
      <ScreenHeader title={t("baysTitle")} lead={t("baysLead")} />
      <div className="space-y-4">
        {bays.map((b) => (
          <Card key={b.id} className={b.active ? "" : "opacity-70"}>
            <p className="mb-3 flex items-center justify-between gap-2">
              <span className="font-bold">{b.name}</span>
              <span className="text-[13px] text-muted">{t(`bayType_${b.type}`)}{b.active ? "" : ` · ${t("bayInactive")}`}</span>
            </p>
            <Collapsible open={false} label={t("bayEdit")}>
              <ActionForm action={saveBayAction} submitLabel={t("baySave")}>
                {fields(b)}
              </ActionForm>
            </Collapsible>
          </Card>
        ))}
        <Card>
          <Collapsible open={false} label={t("bayAdd")}>
            <ActionForm action={saveBayAction} submitLabel={t("bayAdd")}>
              {fields()}
            </ActionForm>
          </Collapsible>
        </Card>
      </div>
    </Page>
  );
}
