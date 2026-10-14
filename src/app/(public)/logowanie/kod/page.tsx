import type { Metadata } from "next";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { CHALLENGE_COOKIE, readFlowCookie } from "@/server/auth/next";
import { CodeForm } from "./code-form";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("auth.code");
  return { title: t("title") };
}

export default async function CodePage({ searchParams }: PageProps<"/logowanie/kod">) {
  const t = await getTranslations("auth.code");
  const challenge = await readFlowCookie(CHALLENGE_COOKIE);
  const channel = challenge?.split(":")[0];
  const { next } = await searchParams;
  return (
    <div className="space-y-8">
      <div className="space-y-3">
        <h1 className="display text-4xl">{t("title")}</h1>
        <p className="text-muted">{challenge ? (channel === "sms" ? t("leadSms") : t("leadEmail")) : t("noChallenge")}</p>
      </div>
      {challenge && <CodeForm next={typeof next === "string" ? next : ""} />}
      <p className="text-center text-[15px]">
        <Link href="/logowanie" className="text-muted underline underline-offset-4 hover:text-ink">
          {t("restart")}
        </Link>
      </p>
    </div>
  );
}
