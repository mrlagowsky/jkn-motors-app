import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { ButtonLink } from "@/components/ui/button";
import { Notice } from "@/components/ui/layout";
import { MagicLinkForm } from "./magic-link-form";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("auth.magic");
  return { title: t("title") };
}

/**
 * Magic link landing. Signing in needs a button press (POST): mail scanners
 * that prefetch links must not consume the one-time token.
 */
export default async function MagicLinkPage({ searchParams }: PageProps<"/logowanie/link">) {
  const t = await getTranslations("auth.magic");
  const { t: token } = await searchParams;
  return (
    <div className="space-y-8">
      <div className="space-y-3">
        <h1 className="display text-4xl">{t("title")}</h1>
        {typeof token === "string" && token ? <p className="text-muted">{t("lead")}</p> : null}
      </div>
      {typeof token === "string" && token ? (
        <MagicLinkForm token={token} />
      ) : (
        <div className="space-y-5">
          <Notice tone="danger">{t("invalid")}</Notice>
          <ButtonLink href="/logowanie" block>
            {t("toSignIn")}
          </ButtonLink>
        </div>
      )}
    </div>
  );
}
