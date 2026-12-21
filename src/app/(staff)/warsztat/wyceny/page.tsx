import type { Metadata, Route } from "next";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { Eyebrow } from "@/components/brand/speed-lines";
import { ChevronRightIcon } from "@/components/ui/icons";
import { EmptyState, Page, ScreenHeader } from "@/components/ui/layout";
import { Tabs } from "@/components/ui/tabs";
import { addDaysToDay, warsawDay } from "@/lib/calendar";
import { formatDate, formatPriceRange } from "@/lib/format";
import { requireOfficeView } from "@/server/auth/next";
import { now } from "@/server/clock";
import { quotesBoard } from "@/server/quotes/service";
import { staffCounts } from "@/server/visits/queries";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("quotesBoard");
  return { title: t("title") };
}

type Row = Awaited<ReturnType<typeof quotesBoard>>["waiting"][number];
const day = (d: string) => d.split("-").reverse().join(".");

/**
 * W warsztacie → Wyceny (owner 22.12.2026): the quotes themselves, apart from
 * the cars — waiting for the customer (soonest to expire first) and accepted
 * ones still to be planned. Each row opens the quote on its zlecenie.
 */
export default async function QuotesBoardPage() {
  const actor = await requireOfficeView();
  const t = await getTranslations("quotesBoard");
  const tq = await getTranslations("quotes");
  const tb = await getTranslations("booking");
  const ta = await getTranslations("archive");
  const tw = await getTranslations("staff.workshop");
  const tl = await getTranslations("labels");
  const [board, counts] = await Promise.all([quotesBoard(actor), staffCounts(actor)]);
  const today = warsawDay(now());
  const tomorrow = addDaysToDay(today, 1);

  const row = (r: Row, section: "waiting" | "accepted") => {
    const expiring = section === "waiting" && r.validUntil <= tomorrow;
    const amount = r.grossGrosze != null ? formatPriceRange(r.grossGrosze, r.grossMaxGrosze) : null;
    return (
      <li key={r.id}>
        <Link href={`/wizyty/${r.visitId}?tab=pozycje#wycena` as Route} className="flex min-h-touch items-center justify-between gap-3 py-3 hover:text-red2">
          <span className="min-w-0 flex-1 space-y-0.5">
            <span className={`block text-[13px] font-bold uppercase tracking-wide ${section === "accepted" ? "text-success" : expiring ? "text-danger" : "text-warning"}`}>
              {section === "accepted"
                ? r.type === "initial"
                  ? t("planRepair")
                  : t("extraAccepted")
                : `${t("typeLine", { type: tq(`type_${r.type}`), version: r.version })}${expiring ? ` · ${t("expiresSoon")}` : ""}`}
            </span>
            <span className="flex flex-wrap items-center gap-2 font-bold">
              {r.make} {r.model}
              {r.vip && <span className="rounded border border-red px-1 text-[11px] text-red2">{tl("vip")}</span>}
            </span>
            <span className="block text-[15px] text-muted">
              {[r.plate, `${r.customerFirst} ${r.customerLast}`.trim(), r.number ? tl("orderNumber", { number: r.number }) : null].filter(Boolean).join(" · ")}
            </span>
            <span className="block text-[13px] text-muted">
              {[
                amount,
                section === "waiting"
                  ? t("sentUntil", { sent: r.sentAt ? formatDate(r.sentAt) : "—", until: day(r.validUntil) })
                  : t("acceptedOn", { date: r.decidedAt ? formatDate(r.decidedAt) : "—" }),
                section === "accepted" && r.method && r.method !== "app" ? t("recordedByStaff") : null,
              ]
                .filter(Boolean)
                .join(" · ")}
            </span>
          </span>
          <ChevronRightIcon className="shrink-0 text-muted" />
        </Link>
      </li>
    );
  };

  return (
    <Page>
      <ScreenHeader title={tw("title")} />
      <Tabs
        current="wyceny"
        items={[
          { key: "auta", label: tb("tabCars"), href: "/warsztat", count: counts.inWorkshop },
          { key: "terminarz", label: tb("title"), href: "/terminarz" },
          { key: "wyceny", label: t("title"), href: "/warsztat/wyceny", count: board.waiting.length },
          { key: "archiwum", label: ta("title"), href: "/warsztat/archiwum" },
        ]}
      />
      <div className="space-y-10">
        <section id="czekaja" aria-labelledby="czekaja-title" className="scroll-mt-4">
          <Eyebrow className="mb-1"><span id="czekaja-title">{t("waitingTitle")} · {board.waiting.length}</span></Eyebrow>
          <p className="mb-3 text-[15px] text-muted">{t("waitingHint")}</p>
          {board.waiting.length === 0 ? (
            <EmptyState>{t("waitingEmpty")}</EmptyState>
          ) : (
            <ul className="divide-y divide-line border-y border-line">{board.waiting.map((r) => row(r, "waiting"))}</ul>
          )}
        </section>
        <section id="zaakceptowane" aria-labelledby="zaakceptowane-title" className="scroll-mt-4">
          <Eyebrow className="mb-1"><span id="zaakceptowane-title">{t("acceptedTitle")} · {board.accepted.length}</span></Eyebrow>
          <p className="mb-3 text-[15px] text-muted">{t("acceptedHint")}</p>
          {board.accepted.length === 0 ? (
            <EmptyState>{t("acceptedEmpty")}</EmptyState>
          ) : (
            <ul className="divide-y divide-line border-y border-line">{board.accepted.map((r) => row(r, "accepted"))}</ul>
          )}
        </section>
        {!board.canSeeCosts && <p className="text-[15px] text-muted">{tq("amountsHidden")}</p>}
      </div>
    </Page>
  );
}
