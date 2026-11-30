import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { redirect } from "next/navigation";
import { ButtonLink } from "@/components/ui/button";
import { getActor, homeFor } from "@/server/auth/next";
import { SignInForm } from "./sign-in-form";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("auth.signIn");
  return { title: t("title") };
}

export default async function SignInPage({ searchParams }: PageProps<"/logowanie">) {
  const actor = await getActor();
  if (actor) redirect(homeFor(actor.user.role));
  const t = await getTranslations("auth.signIn");
  const { next } = await searchParams;
  return (
    <div className="space-y-8">
      <div className="space-y-3">
        <h1 className="display text-4xl">{t("title")}</h1>
        <p className="text-muted">{t("lead")}</p>
      </div>
      <SignInForm next={typeof next === "string" ? next : ""} />
      {/* Staff sign in with password + 2FA on their own page; this form never sends them a code. */}
      <div className="space-y-3 border-t border-line pt-6">
        <p className="text-center text-[15px] text-muted">{t("staffHint")}</p>
        <ButtonLink href="/zespol/logowanie" variant="secondary" block>
          {t("staffLink")}
        </ButtonLink>
      </div>
    </div>
  );
}
