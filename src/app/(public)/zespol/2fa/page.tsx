import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { redirect } from "next/navigation";
import { MFA_COOKIE, readFlowCookie } from "@/server/auth/next";
import { TotpForm } from "../forms";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("auth.totp");
  return { title: t("title") };
}

export default async function TotpPage({ searchParams }: PageProps<"/zespol/2fa">) {
  if (!(await readFlowCookie(MFA_COOKIE))) redirect("/zespol/logowanie");
  const t = await getTranslations("auth.totp");
  const { next } = await searchParams;
  return (
    <div className="space-y-8">
      <div className="space-y-3">
        <h1 className="display text-4xl">{t("title")}</h1>
        <p className="text-muted">{t("lead")}</p>
      </div>
      <TotpForm mode="verify" next={typeof next === "string" ? next : ""} />
    </div>
  );
}
