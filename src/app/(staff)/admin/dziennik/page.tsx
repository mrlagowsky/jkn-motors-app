import type { Metadata, Route } from "next";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { buttonClass } from "@/components/ui/button-styles";
import { Field, Select } from "@/components/ui/field";
import { EmptyState, Page, ScreenHeader } from "@/components/ui/layout";
import { formatDateTime } from "@/lib/format";
import { auditFilterOptions, readAuditFilter, searchAudit } from "@/server/audit/query";
import { requireAdmin } from "@/server/auth/next";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("admin.audit");
  return { title: t("title") };
}

/** Where an entity id leads to in the staff app. */
const ENTITY_LINKS: Record<string, string> = {
  customer: "/klienci/",
  vehicle: "/pojazdy/",
  visit: "/wizyty/",
  service_action: "/admin/katalog/",
  message_template: "/admin/szablony/",
  employee: "/admin/zespol/",
};

/** Audit log: searchable who, what, when, before and after; CSV export (spec §9). */
export default async function AuditPage({ searchParams }: PageProps<"/admin/dziennik">) {
  const actor = await requireAdmin();
  const sp = await searchParams;
  const filter = readAuditFilter(sp);
  const page = Math.max(0, Number(typeof sp.page === "string" ? sp.page : 0) || 0);
  const t = await getTranslations("admin.audit");
  const [{ rows, hasMore }, options] = await Promise.all([searchAudit(actor, filter, page), auditFilterOptions(actor)]);
  const params = new URLSearchParams(Object.entries({ q: filter.q, entity: filter.entity, actor: filter.actorId, from: filter.from, to: filter.to }).filter((e): e is [string, string] => !!e[1]));
  const withPage = (p: number) => {
    const next = new URLSearchParams(params);
    if (p > 0) next.set("page", String(p));
    return `/admin/dziennik${next.size ? `?${next}` : ""}` as Route;
  };

  return (
    <Page>
      <ScreenHeader eyebrow={(await getTranslations("admin"))("title")} title={t("title")} lead={t("lead")} />
      <form method="get" className="mb-6 space-y-4 rounded-card border border-line p-4" role="search">
        <Field id="q" name="q" type="search" label={t("q")} hint={t("qHint")} defaultValue={filter.q ?? ""} />
        <div className="grid gap-4 sm:grid-cols-2">
          <Select id="entity" name="entity" label={t("entity")} defaultValue={filter.entity ?? ""}>
            <option value="">{t("all")}</option>
            {options.entities.map((e) => (
              <option key={e} value={e}>{e}</option>
            ))}
          </Select>
          <Select id="actor" name="actor" label={t("actor")} defaultValue={filter.actorId ?? ""}>
            <option value="">{t("all")}</option>
            <option value="system">{t("system")}</option>
            {options.staff.map((s) => (
              <option key={s.id} value={s.id}>{`${s.firstName} ${s.lastName}`.trim()}</option>
            ))}
          </Select>
          <Field id="from" name="from" type="date" label={t("from")} defaultValue={filter.from ?? ""} />
          <Field id="to" name="to" type="date" label={t("to")} defaultValue={filter.to ?? ""} />
        </div>
        <div className="grid grid-cols-2 gap-2">
          <button type="submit" className={buttonClass("primary")}>{t("search")}</button>
          <a href={`/admin/dziennik/csv${params.size ? `?${params}` : ""}`} className={buttonClass("secondary")} download>
            {t("csv")}
          </a>
        </div>
        <p className="text-[13px] text-muted">{t("csvHint")}</p>
      </form>

      {rows.length === 0 ? (
        <EmptyState>{t("empty")}</EmptyState>
      ) : (
        <ol className="divide-y divide-line border-y border-line">
          {rows.map((r) => {
            const base = ENTITY_LINKS[r.entity];
            return (
              <li key={r.id} className="py-3">
                <p className="flex flex-wrap justify-between gap-2 text-[15px]">
                  <span className="font-semibold">
                    {r.entity} · {r.action}
                  </span>
                  <time className="text-muted" dateTime={r.at.toISOString()}>
                    {formatDateTime(r.at)}
                  </time>
                </p>
                <p className="text-[13px] text-muted">
                  {r.actorFirst ? `${r.actorFirst} ${r.actorLast ?? ""}`.trim() : t("system")}
                  {r.reason ? ` · ${r.reason}` : ""}
                  {r.entityId && base ? (
                    <>
                      {" · "}
                      <Link href={`${base}${r.entityId}` as Route} className="underline underline-offset-4">{t("open")}</Link>
                    </>
                  ) : null}
                </p>
                {(r.before != null || r.after != null) && (
                  <details className="mt-1 text-[13px]">
                    <summary className="cursor-pointer text-muted">{t("details")}</summary>
                    <pre className="mt-1 overflow-x-auto rounded-media bg-bg2 p-2 text-[12px]">
                      {JSON.stringify({ before: r.before, after: r.after }, null, 2)}
                    </pre>
                  </details>
                )}
              </li>
            );
          })}
        </ol>
      )}
      <nav className="mt-4 flex justify-between gap-2" aria-label={t("pages")}>
        {page > 0 ? <Link href={withPage(page - 1)} className={buttonClass("ghost")}>{t("newer")}</Link> : <span />}
        {hasMore ? <Link href={withPage(page + 1)} className={buttonClass("ghost")}>{t("older")}</Link> : <span />}
      </nav>
    </Page>
  );
}
