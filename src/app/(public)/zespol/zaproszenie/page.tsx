import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { ButtonLink } from "@/components/ui/button";
import { Notice } from "@/components/ui/layout";
import { getStaffInvite } from "@/server/auth/staff-flows";
import { AcceptInviteForm } from "../forms";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("auth.invite");
  return { title: t("title") };
}

export default async function StaffInvitePage({ searchParams }: PageProps<"/zespol/zaproszenie">) {
  const t = await getTranslations("auth.invite");
  const { t: raw } = await searchParams;
  const token = typeof raw === "string" ? raw : "";
  const invite = token ? await getStaffInvite(token) : ({ ok: false, reason: "invalid" } as const);
  if (!invite.ok) {
    return (
      <div className="space-y-6">
        <h1 className="display text-4xl">{t("title")}</h1>
        <Notice tone="warning">{t(`errors.${invite.reason}`)}</Notice>
        <ButtonLink href="/zespol/logowanie" block>
          {t("toSignIn")}
        </ButtonLink>
      </div>
    );
  }
  return (
    <div className="space-y-8">
      <div className="space-y-3">
        <h1 className="display text-4xl">{t("title")}</h1>
        <p className="text-muted">{t("lead", { name: invite.user.firstName, email: invite.user.email ?? "" })}</p>
      </div>
      <AcceptInviteForm token={token} />
    </div>
  );
}
