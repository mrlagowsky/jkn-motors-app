import type { Metadata, Route } from "next";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { buttonClass } from "@/components/ui/button-styles";
import { ChevronRightIcon } from "@/components/ui/icons";
import { EmptyState, Page, ScreenHeader } from "@/components/ui/layout";
import { Tabs } from "@/components/ui/tabs";
import { formatDate, formatKm, formatMoney, formatMonthYear } from "@/lib/format";
import { requireOfficeView } from "@/server/auth/next";
import { deliveredArchive, staffCounts } from "@/server/visits/queries";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("archive");
  return { title: t("title") };
}

/**
 * Archiwum (owner, 02.11.2026): every car handed over, one after another by
 * the date of handover — newest or oldest first — with what was done; search
 * by car, plate, customer or visit number.
 */
export default async function ArchivePage({ searchParams }: PageProps<"/warsztat/archiwum">) {
  const actor = await requireOfficeView();
  const sp = await searchParams;
  const q = typeof sp.q === "string" ? sp.q.trim() : "";
  const oldestFirst = sp.kolejnosc === "najstarsze";
  const page = typeof sp.strona === "string" ? Number(sp.strona) || 1 : 1;
  const t = await getTranslations("archive");
  const tw = await getTranslations("staff.workshop");
  const tb = await getTranslations("booking");
  const tl = await getTranslations("labels");
  const tqb = await getTranslations("quotesBoard");
  const [archive, counts] = await Promise.all([deliveredArchive(actor, { q, oldestFirst, page }), staffCounts(actor)]);

  const href = (o: { q?: string; kolejnosc?: string | null; strona?: number }) => {
    const p = new URLSearchParams();
    const query = o.q ?? q;
    const order = o.kolejnosc === undefined ? (oldestFirst ? "najstarsze" : null) : o.kolejnosc;
    if (query) p.set("q", query);
    if (order) p.set("kolejnosc", order);
    if (o.strona && o.strona > 1) p.set("strona", String(o.strona));
    const s = p.toString();
    return (s ? `/warsztat/archiwum?${s}` : "/warsztat/archiwum") as Route;
  };
  const segment = (active: boolean) =>
    `inline-flex min-h-touch items-center px-4 text-[15px] font-semibold transition-colors ${active ? "bg-red/15 text-ink" : "text-muted hover:text-ink"}`;
  // Month headings as the list goes.
  const months = [...new Set(archive.rows.map((r) => formatMonthYear(r.deliveredAt ?? r.checkedInAt)))];

  return (
    <Page>
      <ScreenHeader title={tw("title")} />
      <Tabs
        current="archiwum"
        items={[
          { key: "auta", label: tb("tabCars"), href: "/warsztat", count: counts.inWorkshop },
          { key: "terminarz", label: tb("title"), href: "/terminarz" },
          { key: "wyceny", label: tqb("title"), href: "/warsztat/wyceny" },
          { key: "archiwum", label: t("title"), href: "/warsztat/archiwum" },
        ]}
      />

      <form action="/warsztat/archiwum" method="get" role="search" className="mb-3 flex gap-2">
        {oldestFirst && <input type="hidden" name="kolejnosc" value="najstarsze" />}
        <label htmlFor="archive-q" className="sr-only">{t("search")}</label>
        <input
          id="archive-q"
          name="q"
          type="search"
          defaultValue={q}
          placeholder={t("searchPlaceholder")}
          className="block min-h-touch w-full min-w-0 rounded-[10px] border border-line bg-bg2 px-4 text-[17px] text-ink placeholder:text-muted/70 focus:border-muted focus:outline-none"
        />
        <button type="submit" className={buttonClass("secondary")}>{t("searchSubmit")}</button>
      </form>

      <div className="mb-6 flex flex-wrap items-center justify-between gap-2">
        <p className="text-[15px] text-muted">{q ? t("found", { n: archive.total, q }) : t("total", { n: archive.total })}</p>
        <div className="inline-flex overflow-hidden rounded-full border border-line" role="group" aria-label={t("order")}>
          <Link href={href({ kolejnosc: null })} aria-current={!oldestFirst ? "page" : undefined} className={segment(!oldestFirst)}>↓ {t("newest")}</Link>
          <Link href={href({ kolejnosc: "najstarsze" })} aria-current={oldestFirst ? "page" : undefined} className={`${segment(oldestFirst)} border-l border-line`}>↑ {t("oldest")}</Link>
        </div>
      </div>

      {archive.rows.length === 0 ? (
        <EmptyState>{q ? t("noneFound") : t("empty")}</EmptyState>
      ) : (
        <div className="space-y-8">
          {months.map((m) => (
            <section key={m} aria-label={m}>
              <h2 className="label mb-2 text-muted">{m}</h2>
              <ul className="divide-y divide-line border-y border-line">
                {archive.rows
                  .filter((r) => formatMonthYear(r.deliveredAt ?? r.checkedInAt) === m)
                  .map((r) => (
                    <li key={r.id}>
                      <Link href={`/wizyty/${r.id}` as Route} className="flex min-h-touch items-center justify-between gap-3 py-3 hover:text-red2">
                        <span className="min-w-0 flex-1 space-y-0.5">
                          <span className="block text-[13px] font-semibold text-muted">
                            {t("handedOver", { date: formatDate(r.deliveredAt ?? r.checkedInAt) })}
                            {r.number ? ` · ${tl("orderNumber", { number: r.number })}` : ""}
                            {r.isBackfill ? ` · ${t("backfill")}` : ""}
                          </span>
                          <span className="block font-bold">{r.make} {r.model}</span>
                          <span className="block text-[15px] text-muted">{[r.plate, `${r.customerFirst} ${r.customerLast}`.trim()].filter(Boolean).join(" · ")}</span>
                          {r.itemNames.length > 0 && (
                            <span className="block truncate text-[15px]">
                              {r.itemNames.slice(0, 3).join(", ")}
                              {r.itemNames.length > 3 ? ` ${t("more", { n: r.itemNames.length - 3 })}` : ""}
                            </span>
                          )}
                          <span className="block text-[13px] text-muted">
                            {[r.mileageOutKm != null ? formatKm(r.mileageOutKm) : null, r.gross != null && r.gross > 0 ? `${formatMoney(r.gross)} ${tl("gross")}` : null]
                              .filter(Boolean)
                              .join(" · ")}
                          </span>
                        </span>
                        <ChevronRightIcon className="shrink-0 text-muted" />
                      </Link>
                    </li>
                  ))}
              </ul>
            </section>
          ))}
        </div>
      )}

      {archive.pages > 1 && (
        <nav aria-label={t("pages")} className="mt-8 flex items-center justify-between gap-2">
          {archive.page > 1 ? <Link href={href({ strona: archive.page - 1 })} className={buttonClass("secondary")}>← {t("prev")}</Link> : <span />}
          <span className="text-[15px] text-muted">{t("pageOf", { page: archive.page, pages: archive.pages })}</span>
          {archive.page < archive.pages ? <Link href={href({ strona: archive.page + 1 })} className={buttonClass("secondary")}>{t("next")} →</Link> : <span />}
        </nav>
      )}
    </Page>
  );
}
