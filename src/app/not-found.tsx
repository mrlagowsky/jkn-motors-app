import { getTranslations } from "next-intl/server";
import { Logo } from "@/components/brand/logo";
import { ButtonLink } from "@/components/ui/button";

export default async function NotFound() {
  const t = await getTranslations("notFound");
  return (
    <main id="main" className="mx-auto flex min-h-dvh max-w-md flex-col justify-center gap-6 px-4">
      <Logo variant="compact" width={120} className="self-center" />
      <h1 className="display text-4xl">{t("title")}</h1>
      <p className="text-muted">{t("lead")}</p>
      <ButtonLink href="/" block>
        {t("home")}
      </ButtonLink>
    </main>
  );
}
