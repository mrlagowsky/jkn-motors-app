import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { requireStaff } from "@/server/auth/next";
import { TotpForm } from "../forms";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("auth.stepUp");
  return { title: t("title") };
}

/** Step-up: sensitive admin actions ask for 2FA again (spec §2). */
export default async function StepUpPage({ searchParams }: PageProps<"/zespol/potwierdz">) {
  await requireStaff();
  const t = await getTranslations("auth.stepUp");
  const { next } = await searchParams;
  return (
    <div className="space-y-8">
      <div className="space-y-3">
        <h1 className="display text-4xl">{t("title")}</h1>
        <p className="text-muted">{t("lead")}</p>
      </div>
      <TotpForm mode="stepUp" next={typeof next === "string" ? next : ""} />
    </div>
  );
}
