import type { Metadata, Route } from "next";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { ButtonLink } from "@/components/ui/button";
import { ChevronRightIcon } from "@/components/ui/icons";
import { Page, ScreenHeader } from "@/components/ui/layout";
import { formatDateTime } from "@/lib/format";
import { requireAdmin } from "@/server/auth/next";
import { listStaff } from "@/server/staff/service";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("admin.team");
  return { title: t("title") };
}

export default async function TeamPage() {
  const actor = await requireAdmin();
  const t = await getTranslations("admin.team");
  const tr = await getTranslations("admin.roles");
  const ts = await getTranslations("admin.statuses");
  const staff = await listStaff(actor);
  return (
    <Page>
      <ScreenHeader eyebrow={(await getTranslations("admin"))("title")} title={t("title")} action={<ButtonLink href="/admin/zespol/nowy">{t("add")}</ButtonLink>} />
      <ul className="divide-y divide-line border-y border-line">
        {staff.map((m) => (
          <li key={m.id}>
            <Link href={`/admin/zespol/${m.id}` as Route} className="flex min-h-touch items-center justify-between gap-4 py-4 hover:text-red2">
              <span>
                <span className="block font-bold">
                  {m.firstName} {m.lastName}
                </span>
                <span className="block text-[15px] text-muted">
                  {tr(m.role)} · {ts(m.status)}
                  {m.status === "active" && !m.totpEnabledAt ? ` · ${t("twoFaOff")}` : ""}
                </span>
                <span className="block text-[13px] text-muted">
                  {m.lastLoginAt ? t("lastLogin", { date: formatDateTime(m.lastLoginAt) }) : t("neverLoggedIn")}
                </span>
              </span>
              <ChevronRightIcon className="shrink-0 text-muted" />
            </Link>
          </li>
        ))}
      </ul>
    </Page>
  );
}
