import type { Metadata } from "next";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { redirect } from "next/navigation";
import { getActor, homeFor } from "@/server/auth/next";
import { StaffPasswordForm } from "../forms";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("auth.staff");
  return { title: t("title") };
}

/** Staff sign-in: password + mandatory TOTP (spec §14). */
export default async function StaffSignInPage({ searchParams }: PageProps<"/zespol/logowanie">) {
  const actor = await getActor();
  if (actor) redirect(homeFor(actor.user.role));
  const t = await getTranslations("auth.staff");
  const { next } = await searchParams;
  return (
    <div className="space-y-8">
      <div className="space-y-3">
        <h1 className="display text-4xl">{t("title")}</h1>
        <p className="text-muted">{t("lead")}</p>
      </div>
      <StaffPasswordForm next={typeof next === "string" ? next : ""} />
      <p className="text-center text-[15px]">
        <Link href="/logowanie" className="text-muted underline underline-offset-4 hover:text-ink">
          {t("customerLink")}
        </Link>
      </p>
    </div>
  );
}
