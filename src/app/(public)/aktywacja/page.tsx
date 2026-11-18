import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { ButtonLink } from "@/components/ui/button";
import { Notice } from "@/components/ui/layout";
import { toggleState } from "@/lib/consents";
import { getActivation } from "@/server/auth/customer-flows";
import { getConsents } from "@/server/consents/service";
import { getSettings } from "@/server/settings/service";
import { activateAction } from "./actions";
import { ActivationForm } from "./activation-form";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("activation");
  return { title: t("title") };
}

/** Invite link target (spec §3): single use, valid 7 days; confirms name and consents. */
export default async function ActivationPage({ searchParams }: PageProps<"/aktywacja">) {
  const t = await getTranslations("activation");
  const { t: raw } = await searchParams;
  const token = typeof raw === "string" ? raw : "";
  const activation = token ? await getActivation(token) : ({ ok: false, reason: "invalid" } as const);

  if (!activation.ok) {
    return (
      <div className="space-y-6">
        <h1 className="display text-4xl">{t("title")}</h1>
        <Notice tone="warning">{t(`errors.${activation.reason}`)}</Notice>
        <ButtonLink href="/logowanie" block>
          {t("toSignIn")}
        </ButtonLink>
      </div>
    );
  }

  // Consents given at the counter (staff phone) show as they are, so pressing
  // "Aktywuj konto" keeps them instead of recording a withdrawal.
  const [legal, business, consents] = await Promise.all([
    getSettings("legal"),
    getSettings("business"),
    getConsents(activation.user.id),
  ]);
  return (
    <div className="space-y-8">
      <div className="space-y-3">
        <h1 className="display text-4xl">{t("greeting", { name: activation.user.firstName })}</h1>
        <p className="text-muted">{t("lead")}</p>
      </div>
      <ActivationForm
        action={activateAction}
        token={token}
        firstName={activation.user.firstName}
        lastName={activation.user.lastName}
        privacyNotice={legal.privacyNoticePl}
        contactEmail={business.email}
        current={toggleState(consents)}
      />
    </div>
  );
}
