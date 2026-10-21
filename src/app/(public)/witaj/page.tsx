import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { InstallGuide } from "@/components/pwa/install-guide";
import { PushToggle } from "@/components/pwa/push-toggle";
import { vapidPublicKey } from "@/server/messaging/providers";
import { ButtonLink } from "@/components/ui/button";
import { requireCustomer } from "@/server/auth/next";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("welcome");
  return { title: t("title") };
}

/** After activation: the "Add to home screen" guide for iOS or Android (spec §3). */
export default async function WelcomePage() {
  await requireCustomer();
  const t = await getTranslations("welcome");
  return (
    <div className="space-y-8">
      <div className="space-y-3">
        <h1 className="display text-5xl">{t("title")}</h1>
        <p className="text-muted">{t("lead")}</p>
      </div>
      <InstallGuide />
      <PushToggle vapidPublicKey={vapidPublicKey()} />
      <ButtonLink href="/garaz" block>
        {t("continue")}
      </ButtonLink>
    </div>
  );
}
