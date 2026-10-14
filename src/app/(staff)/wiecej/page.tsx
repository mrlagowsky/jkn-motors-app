import type { Metadata } from "next";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { Eyebrow } from "@/components/brand/speed-lines";
import { Button } from "@/components/ui/button";
import { ChevronRightIcon } from "@/components/ui/icons";
import { Page, ScreenHeader } from "@/components/ui/layout";
import { requireStaff } from "@/server/auth/next";
import { signOutAction } from "../../sign-out-action";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("staff.more");
  return { title: t("title") };
}

function Row({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <li>
      <Link
        href={href as "/profil"}
        className="flex min-h-touch items-center justify-between border-b border-line py-3 font-semibold hover:text-red2"
      >
        {children}
        <ChevronRightIcon className="text-muted" />
      </Link>
    </li>
  );
}

export default async function MorePage() {
  const actor = await requireStaff();
  const t = await getTranslations("staff.more");
  const tc = await getTranslations("common");
  const isAdmin = actor.user.role === "admin";
  return (
    <Page>
      <ScreenHeader title={t("title")} />
      <ul className="mb-8">
        <Row href="/profil">{t("profile")}</Row>
        {process.env.NODE_ENV !== "production" && <Row href="/admin/wiadomosci">{t("outbox")}</Row>}
      </ul>
      {isAdmin && (
        <>
          <Eyebrow className="mb-2">{t("admin")}</Eyebrow>
          <ul className="mb-8">
            <Row href="/admin/zespol">{t("team")}</Row>
            <Row href="/admin/ustawienia">{t("settings")}</Row>
            <Row href="/admin/katalog">{t("catalog")}</Row>
            <Row href="/admin/szablony">{t("templates")}</Row>
            <Row href="/admin/dziennik">{t("audit")}</Row>
          </ul>
        </>
      )}
      <form action={signOutAction}>
        <Button type="submit" variant="secondary" block>
          {tc("signOut")}
        </Button>
      </form>
    </Page>
  );
}
