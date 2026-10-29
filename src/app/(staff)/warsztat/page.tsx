import type { Metadata, Route } from "next";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { ChevronRightIcon } from "@/components/ui/icons";
import { EmptyState, Page, ScreenHeader } from "@/components/ui/layout";
import { StatusChip, staffStatusLabel } from "@/components/ui/status";
import { Tabs } from "@/components/ui/tabs";
import { requireStaff } from "@/server/auth/next";
import { openQuoteVisitIds } from "@/server/quotes/service";
import { workshopBoard } from "@/server/visits/queries";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("staff.workshop");
  return { title: t("title") };
}

const ORDER = ["checked_in", "diagnosing", "quote_pending", "in_progress", "waiting_parts", "on_hold", "quality_check", "ready"];

/** Cars currently in, grouped by status; filter "Moje"; VIP badge; overdue ready dates in red (spec §9). */
export default async function WorkshopPage({ searchParams }: PageProps<"/warsztat">) {
  const actor = await requireStaff();
  const { filtr } = await searchParams;
  const mine = filtr === "moje";
  const t = await getTranslations("staff.workshop");
  const tw = await getTranslations("workshopBoard");
  const ts = await getTranslations("statuses");
  const tl = await getTranslations("labels");
  const tq = await getTranslations("quotes");
  const tb = await getTranslations("booking");
  const [rows, open] = await Promise.all([workshopBoard(actor, { mine }), openQuoteVisitIds()]);
  // Extra work waiting for the customer (an initial quote already shows as its own status).
  const awaiting = new Set(open.filter((q) => q.type === "additional").map((q) => q.visitId));
  const today = new Date().toISOString().slice(0, 10);
  const groups = ORDER.map((s) => ({ status: s, rows: rows.filter((r) => r.status === s) })).filter((g) => g.rows.length);
  return (
    <Page>
      <ScreenHeader title={t("title")} />
      <Tabs
        current="auta"
        items={[
          { key: "auta", label: tb("tabCars"), href: "/warsztat", count: rows.length },
          { key: "terminarz", label: tb("title"), href: "/terminarz" },
        ]}
      />
      <div className="mb-5 flex gap-2">
        {[
          { key: "all", href: "/warsztat", label: tw("all"), active: !mine },
          { key: "mine", href: "/warsztat?filtr=moje", label: tw("mine"), active: mine },
        ].map((f) => (
          <Link key={f.key} href={f.href as Route} aria-current={f.active ? "page" : undefined} className={`min-h-touch rounded-full border px-5 pt-3 font-semibold ${f.active ? "border-red bg-red/15" : "border-line"}`}>
            {f.label}
          </Link>
        ))}
      </div>
      {groups.length === 0 ? (
        <EmptyState>{t("empty")}</EmptyState>
      ) : (
        <div className="space-y-6">
          {groups.map((g) => (
            <section key={g.status} aria-label={staffStatusLabel(ts, g.status)}>
              <h2 className="mb-2 flex items-center gap-2">
                <StatusChip status={g.status} />
                <span className="text-muted">{g.rows.length}</span>
              </h2>
              <ul className="divide-y divide-line border-y border-line">
                {g.rows.map((r) => {
                  const overdue = r.eta != null && r.eta < today && r.status !== "ready";
                  return (
                    <li key={r.id}>
                      <Link href={`/wizyty/${r.id}` as Route} className="flex min-h-touch items-center justify-between gap-3 py-3 hover:text-red2">
                        <span className="min-w-0">
                          <span className="flex items-center gap-2 font-bold">
                            {r.make} {r.model}
                            {r.vip && <span className="rounded border border-red px-1 text-[11px] text-red2">{tl("vip")}</span>}
                          </span>
                          {awaiting.has(r.id) && <span className="block text-[13px] font-semibold text-warning">{tq("pendingBadge")}</span>}
                          <span className="block text-[15px] text-muted">
                            {[r.plate, `${r.customerFirst} ${r.customerLast}`, r.number].filter(Boolean).join(" · ")}
                          </span>
                          {r.eta && (
                            <span className={`text-[13px] ${overdue ? "font-bold text-danger" : "text-muted"}`}>
                              {tw("eta", { date: r.eta.split("-").reverse().join(".") })}
                              {overdue ? ` · ${tw("overdue")}` : ""}
                            </span>
                          )}
                        </span>
                        <ChevronRightIcon className="shrink-0 text-muted" />
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </section>
          ))}
        </div>
      )}
    </Page>
  );
}
