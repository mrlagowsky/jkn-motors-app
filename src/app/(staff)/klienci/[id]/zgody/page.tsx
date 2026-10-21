import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { ActionForm } from "@/components/ui/action-form";
import { Toggle } from "@/components/ui/field";
import { Notice, Page, ScreenHeader } from "@/components/ui/layout";
import { requireStaff } from "@/server/auth/next";
import { getCustomerCard } from "@/server/customers/service";
import { isDomainError } from "@/server/errors";
import { getSettings } from "@/server/settings/service";
import { consentsHandoverAction } from "../actions";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("customerCard");
  return { title: t("consentsHandoverTitle") };
}

/**
 * "Hand the phone to the customer" (spec §3): short privacy notice and four
 * toggles; the customer taps "Potwierdzam". Stored with method
 * in_person_staff_device and the witnessing employee.
 */
export default async function ConsentsHandoverPage({ params }: PageProps<"/klienci/[id]/zgody">) {
  const actor = await requireStaff();
  const { id } = await params;
  let card;
  try {
    card = await getCustomerCard(actor, id);
  } catch (err) {
    if (isDomainError(err) && err.code === "not_found") notFound();
    throw err;
  }
  const t = await getTranslations("newCustomer");
  const ta = await getTranslations("activation");
  const tc = await getTranslations("consents");
  const legal = await getSettings("legal");
  return (
    <Page narrow>
      <ScreenHeader eyebrow={`${card.user.firstName} ${card.user.lastName}`} title={ta("consentsTitle")} />
      <div className="space-y-5">
        <Notice tone="info">{t("consentsLead")}</Notice>
        <p className="whitespace-pre-line text-[15px] text-muted">{legal.privacyNoticePl ?? ta("noticeMissing")}</p>
        <ActionForm action={consentsHandoverAction} submitLabel={t("confirmConsents")} variant="primary">
          <input type="hidden" name="id" value={card.user.id} />
          <div className="divide-y divide-line">
            {(["service_reminders", "marketing_sms", "marketing_email", "media_use"] as const).map((k) => (
              <Toggle key={k} id={`consent_${k}`} name={`consent_${k}`} label={tc(`${k}.label`)} hint={tc(`${k}.hint`)} defaultChecked={card.consents[k].granted} />
            ))}
          </div>
        </ActionForm>
      </div>
    </Page>
  );
}
