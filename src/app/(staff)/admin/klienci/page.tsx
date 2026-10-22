import type { Metadata, Route } from "next";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { buttonClass } from "@/components/ui/button-styles";
import { Field } from "@/components/ui/field";
import { ChevronRightIcon } from "@/components/ui/icons";
import { EmptyState, Page, ScreenHeader } from "@/components/ui/layout";
import { formatDate } from "@/lib/format";
import { formatPhone } from "@/lib/identity";
import { requireAdmin } from "@/server/auth/next";
import { listCustomers } from "@/server/customers/list";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("customersAdmin");
  return { title: t("title") };
}

/** Klienci (spec §9): list with filters (VIP, no consent, not activated) and CSV export. */
export default async function CustomersAdminPage({ searchParams }: PageProps<"/admin/klienci">) {
  const actor = await requireAdmin();
  const sp = await searchParams;
  const f = {
    q: typeof sp.q === "string" ? sp.q.slice(0, 100) : null,
    vip: sp.vip === "1",
    noConsent: sp.zgody === "0",
    notActivated: sp.konto === "0",
  };
  const t = await getTranslations("customersAdmin");
  const tl = await getTranslations("labels");
  const rows = await listCustomers(actor, f);
  const params = new URLSearchParams(
    Object.entries({ q: f.q ?? "", vip: f.vip ? "1" : "", zgody: f.noConsent ? "0" : "", konto: f.notActivated ? "0" : "" }).filter(([, v]) => v),
  );
  const chip = (key: string, value: string, on: boolean, label: string) => {
    const next = new URLSearchParams(params);
    if (on) next.delete(key);
    else next.set(key, value);
    return (
      <Link href={`/admin/klienci${next.size ? `?${next}` : ""}` as Route} aria-pressed={on} className={`flex min-h-touch items-center rounded-full border px-4 font-semibold ${on ? "border-red bg-red/15" : "border-line"}`}>
        {label}
      </Link>
    );
  };

  return (
    <Page>
      <ScreenHeader
        eyebrow={(await getTranslations("admin"))("title")}
        title={t("title")}
        action={<a href={`/admin/klienci/csv${params.size ? `?${params}` : ""}`} className={buttonClass("secondary")} download>CSV</a>}
      />
      <form method="get" className="mb-4" role="search">
        {f.vip && <input type="hidden" name="vip" value="1" />}
        {f.noConsent && <input type="hidden" name="zgody" value="0" />}
        {f.notActivated && <input type="hidden" name="konto" value="0" />}
        <Field id="q" name="q" type="search" label={t("search")} defaultValue={f.q ?? ""} />
      </form>
      <div className="mb-6 flex flex-wrap gap-2">
        {chip("vip", "1", f.vip, t("fVip"))}
        {chip("zgody", "0", f.noConsent, t("fNoConsent"))}
        {chip("konto", "0", f.notActivated, t("fNotActivated"))}
      </div>
      <p className="mb-3 text-[15px] text-muted">{t("count", { n: rows.length })}</p>
      {rows.length === 0 ? (
        <EmptyState>{t("empty")}</EmptyState>
      ) : (
        <ul className="divide-y divide-line border-y border-line">
          {rows.map((r) => (
            <li key={r.id}>
              <Link href={`/klienci/${r.id}` as Route} className="flex min-h-touch items-center justify-between gap-3 py-3 hover:text-red2">
                <span className="min-w-0">
                  <span className="block font-bold">
                    {`${r.firstName} ${r.lastName}`.trim()}
                    {r.vip && <span className="ml-2 text-[13px] text-red2">VIP</span>}
                  </span>
                  <span className="block truncate text-[15px] text-muted">
                    {[r.companyName, r.phone ? formatPhone(r.phone) : null, t("cars", { n: Number(r.cars) }), r.lastVisit ? t("lastVisit", { date: formatDate(new Date(r.lastVisit)) }) : null].filter(Boolean).join(" · ")}
                  </span>
                  <span className="block text-[13px] text-muted">
                    {tl(`inviteStatus.${r.inviteStatus}`)} · {t("consentsShort", { r: r.serviceReminders ? "✓" : "—", s: r.marketingSms ? "✓" : "—", e: r.marketingEmail ? "✓" : "—" })}
                  </span>
                </span>
                <ChevronRightIcon className="shrink-0 text-muted" />
              </Link>
            </li>
          ))}
        </ul>
      )}
    </Page>
  );
}
