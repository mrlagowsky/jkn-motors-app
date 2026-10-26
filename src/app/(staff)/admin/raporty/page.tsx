import type { Metadata, Route } from "next";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { Eyebrow } from "@/components/brand/speed-lines";
import { Card, EmptyState, Page, ScreenHeader } from "@/components/ui/layout";
import { warsawDay } from "@/lib/calendar";
import { CountUp } from "@/components/ui/count-up";
import { formatMoney } from "@/lib/format";
import { requireAdmin } from "@/server/auth/next";
import { now } from "@/server/clock";
import { reports } from "@/server/reports/service";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("reports");
  return { title: t("title") };
}

const MONTHS = ["sty", "lut", "mar", "kwi", "maj", "cze", "lip", "sie", "wrz", "paź", "lis", "gru"];
const monthLabel = (ym: string) => `${MONTHS[Number(ym.slice(5, 7)) - 1]} ${ym.slice(2, 4)}`;
const pct = (a: number, b: number) => (b > 0 ? Math.round((a / b) * 100) : 0);

/**
 * One measure per row: a thin horizontal bar from a shared baseline, the value
 * as text beside it (single series — no legend). The current month is the
 * only red mark; a hover title gives the exact value.
 */
function Bars({ rows, current }: { rows: { label: string; value: number; text: string }[]; current?: string }) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  return (
    <ul className="space-y-[2px]">
      {rows.map((r) => (
        <li key={r.label} className="grid grid-cols-[4.5rem_1fr_auto] items-center gap-3 py-1" title={`${r.label}: ${r.text}`}>
          <span className="text-[13px] text-muted">{r.label}</span>
          <span className="h-2 rounded-r-[4px] bg-line" style={{ width: "100%" }}>
            <span className={`block h-2 rounded-r-[4px] ${r.label === current ? "bg-red" : "bg-muted"}`} style={{ width: `${(r.value / max) * 100}%` }} />
          </span>
          <span className="text-right text-[13px] tabular-nums">{r.text}</span>
        </li>
      ))}
    </ul>
  );
}

/** Raporty (spec §10, basic): from service records, not accounting. */
export default async function ReportsPage() {
  const actor = await requireAdmin();
  const t = await getTranslations("reports");
  const r = await reports(actor);
  const current = monthLabel(warsawDay(now()).slice(0, 7));
  const revenue = r.byMonth.reduce((n, m) => n + m.gross, 0);
  const visits = r.byMonth.reduce((n, m) => n + m.visits, 0);
  const smsCost = r.smsSpend.reduce((n, m) => n + (m.cost ?? 0), 0);
  const smsPriced = r.smsSpend.some((m) => m.cost != null);
  const dueTotal = Object.values(r.due).reduce((a, b) => a + b, 0);

  return (
    <Page>
      <ScreenHeader eyebrow={(await getTranslations("admin"))("title")} title={t("title")} lead={t("lead")} />
      <div className="space-y-6">
        <ul className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {[
            { label: t("visits12"), n: visits, unit: "" },
            // Whole złoty: the tile is a headline figure; the monthly table has the grosze.
            { label: t("revenue12"), n: Math.round(revenue / 100), unit: " zł" },
            { label: t("due30"), n: dueTotal, unit: "" },
            { label: t("activation"), n: pct(r.activation.activated, r.activation.total), unit: "%" },
          ].map(({ label, n, unit }) => (
            <Card as="li" key={label}>
              {/* The number never breaks inside; only the unit may wrap on a narrow tile. */}
              <p className="display text-2xl sm:text-3xl">
                <span className="whitespace-nowrap">
                  <CountUp value={n} />
                </span>
                {unit}
              </p>
              <p className="mt-1 text-[15px] text-muted">{label}</p>
            </Card>
          ))}
        </ul>

        <Card>
          <Eyebrow className="mb-3">{t("revenueByMonth")}</Eyebrow>
          {r.byMonth.length === 0 ? (
            <EmptyState>{t("noData")}</EmptyState>
          ) : (
            <>
              <Bars current={current} rows={r.byMonth.map((m) => ({ label: monthLabel(m.month), value: m.gross, text: `${formatMoney(m.gross)} · ${t("visitsN", { n: m.visits })}` }))} />
              <details className="mt-3 text-[15px]">
                <summary className="cursor-pointer text-muted">{t("table")}</summary>
                <table className="mt-2 w-full">
                  <thead><tr className="label text-left text-muted"><th className="py-1 font-normal">{t("month")}</th><th className="py-1 font-normal">{t("visitsCol")}</th><th className="py-1 text-right font-normal">{t("grossCol")}</th></tr></thead>
                  <tbody>{r.byMonth.map((m) => <tr key={m.month} className="border-t border-line"><td className="py-1">{m.month}</td><td className="py-1">{m.visits}</td><td className="py-1 text-right tabular-nums">{formatMoney(m.gross)}</td></tr>)}</tbody>
                </table>
              </details>
            </>
          )}
        </Card>

        <Card>
          <Eyebrow className="mb-3">{t("byCategory")}</Eyebrow>
          {r.byCategory.length === 0 ? <EmptyState>{t("noData")}</EmptyState> : <Bars rows={r.byCategory.map((c) => ({ label: c.category, value: c.gross, text: `${formatMoney(c.gross)} · ${t("itemsN", { n: c.items })}` }))} />}
        </Card>

        <Card>
          <Eyebrow className="mb-3">{t("conversion")}</Eyebrow>
          <p className="mb-3 text-[15px] text-muted">{t("conversionLead")}</p>
          <Bars
            rows={[
              { label: t("cNotified"), value: r.conversion.notified, text: String(r.conversion.notified) },
              { label: t("cRequested"), value: r.conversion.requested, text: `${r.conversion.requested} · ${pct(r.conversion.requested, r.conversion.notified)}%` },
              { label: t("cVisited"), value: r.conversion.visited, text: `${r.conversion.visited} · ${pct(r.conversion.visited, r.conversion.notified)}%` },
            ]}
          />
          <p className="mt-3 text-[15px]">
            {t("dueStates")}: {(["overdue", "due", "due_soon", "upcoming"] as const).map((s) => `${t(`state_${s}`)} ${r.due[s] ?? 0}`).join(" · ")}
          </p>
        </Card>

        <Card>
          <Eyebrow className="mb-3">{t("sms")}</Eyebrow>
          <p className="mb-3">{smsPriced ? t("smsTotal", { amount: formatMoney(smsCost) }) : t("smsNoPrice")}</p>
          {r.smsSpend.length > 0 && <Bars current={current} rows={r.smsSpend.map((m) => ({ label: monthLabel(m.month), value: m.parts, text: `${t("partsN", { n: m.parts })}${m.cost != null ? ` · ${formatMoney(m.cost)}` : ""}` }))} />}
        </Card>

        <Card>
          <Eyebrow className="mb-3">{t("campaigns")}</Eyebrow>
          {r.campaigns.length === 0 ? (
            <EmptyState>{t("noCampaigns")}</EmptyState>
          ) : (
            <ul className="divide-y divide-line">
              {r.campaigns.map((c) => (
                <li key={c.id}>
                  <Link href={`/admin/kampanie/${c.id}?krok=wyniki` as Route} className="block py-2 hover:text-red2">
                    <span className="block font-semibold">{c.name}</span>
                    <span className="block text-[15px] text-muted">{t("campaignLine", { recipients: c.recipients, delivered: c.delivered, requests: c.requests })}{c.cost != null ? ` · ${formatMoney(c.cost)}` : ""}</span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card>
          <Eyebrow className="mb-3">{t("top")}</Eyebrow>
          <p className="mb-3 text-[15px] text-muted">{t("topLead")}</p>
          {r.top.length === 0 ? (
            <EmptyState>{t("noData")}</EmptyState>
          ) : (
            <ol className="divide-y divide-line">
              {r.top.map((c, i) => (
                <li key={c.id}>
                  <Link href={`/klienci/${c.id}` as Route} className="flex items-center justify-between gap-3 py-2 hover:text-red2">
                    <span>
                      <span className="text-muted">{i + 1}. </span>
                      <span className="font-semibold">{c.name}</span>
                      {c.vip ? <span className="ml-2 text-[13px] font-bold text-red2">VIP</span> : <span className="ml-2 text-[13px] text-muted">{t("vipCandidate")}</span>}
                    </span>
                    <span className="text-right tabular-nums">{formatMoney(c.gross)}<span className="block text-[13px] text-muted">{t("visitsN", { n: c.visits })}</span></span>
                  </Link>
                </li>
              ))}
            </ol>
          )}
        </Card>

        <p className="text-[13px] text-muted">{t("activationLine", { activated: r.activation.activated, sent: r.activation.sent, total: r.activation.total })}</p>
      </div>
    </Page>
  );
}
