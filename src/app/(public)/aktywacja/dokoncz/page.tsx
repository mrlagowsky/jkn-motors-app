import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { requireCustomer } from "@/server/auth/next";
import { getConsents } from "@/server/consents/service";
import { getSettings } from "@/server/settings/service";
import { finishActivationAction } from "../actions";
import { ActivationForm } from "../activation-form";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("activation");
  return { title: t("title") };
}

/** Customers who signed in with a code before using their invite finish activation here. */
export default async function FinishActivationPage() {
  const actor = await requireCustomer();
  const t = await getTranslations("activation");
  const [legal, consents] = await Promise.all([getSettings("legal"), getConsents(actor.user.id)]);
  return (
    <div className="space-y-8">
      <div className="space-y-3">
        <h1 className="display text-4xl">{t("greeting", { name: actor.user.firstName })}</h1>
        <p className="text-muted">{t("lead")}</p>
      </div>
      <ActivationForm
        action={finishActivationAction}
        firstName={actor.user.firstName}
        lastName={actor.user.lastName}
        privacyNotice={legal.privacyNoticePl}
        current={{
          service_reminders: consents.service_reminders.granted,
          marketing_sms: consents.marketing_sms.granted,
          marketing_email: consents.marketing_email.granted,
          media_use: consents.media_use.granted,
        }}
      />
    </div>
  );
}
