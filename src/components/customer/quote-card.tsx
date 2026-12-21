import type { Route } from "next";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { decideQuoteAction } from "@/app/(customer)/garaz/actions";
import { Eyebrow } from "@/components/brand/speed-lines";
import { Gallery } from "@/components/media/gallery";
import { ActionForm } from "@/components/ui/action-form";
import { buttonClass } from "@/components/ui/button-styles";
import { TextArea } from "@/components/ui/field";
import { Card, Notice } from "@/components/ui/layout";
import { formatDate, formatMoney, formatPriceRange } from "@/lib/format";
import type { visitViewForCustomer } from "@/server/visits/queries";

type View = Awaited<ReturnType<typeof visitViewForCustomer>>;
type Quote = View["quotes"][number];

const day = (d: string) => d.split("-").reverse().join(".");

/**
 * The quote the customer decides on (US-C06/C07): what we found (reason,
 * photos, video), the lines and the total (net and VAT for companies), until
 * when it stands, and Akceptuję / Odrzucam / Mam pytanie. Decided and expired
 * quotes stay as a short history. Amounts are null when not priced (F4) and
 * are then left out, never shown as "0,00 zł".
 */
export async function QuoteCards({ view, part }: { view: View; part: "open" | "history" }) {
  const t = await getTranslations("quotes");
  const tl = await getTranslations("labels");
  const tv = await getTranslations("customerVisit");
  const open = part === "open" ? view.quotes.filter((q) => q.status === "sent") : [];
  const past = part === "history" ? view.quotes.filter((q) => q.status !== "sent") : [];
  if (open.length === 0 && past.length === 0) return null;
  const ask = (q: Quote) =>
    `/wiadomosci?pytanie=${encodeURIComponent(t("c_askAbout", { number: view.visit.number ?? "", version: q.version }))}&auto=${view.vehicle.id}`;

  const lines = (q: Quote) => (
    <>
      <ul className="divide-y divide-line">
        {q.lines.map((l) => (
          <li key={l.itemId} className="py-3">
            <p className="flex justify-between gap-3">
              <span className="font-semibold">{l.name}</span>
              {l.gross != null && <span className="shrink-0 text-right tabular-nums">{formatPriceRange(l.gross, l.grossMax)}</span>}
            </p>
            {/* No kind word for "other": "Inne" says nothing to a customer (owner 15.12.2026). */}
            <p className="text-[15px] text-muted">{[l.kind === "other" ? null : tl(`kindsPlanned.${l.kind}`), l.component].filter(Boolean).join(" · ")}</p>
            {l.estimated && <p className="text-[13px] text-warning">{tv("estimated")}</p>}
            {l.description && <p className="text-[15px]">{l.description}</p>}
            {l.net != null && <p className="text-[13px] text-muted">{formatMoney(l.net)} {tl("net")} · {tl("vat")} {l.vatRate}%</p>}
          </li>
        ))}
      </ul>
      {q.gross != null && (
        <div className="mt-3 border-t border-line pt-3">
          {q.net != null && <p className="flex justify-between text-muted"><span>{tl("net")}</span><span>{formatMoney(q.net)}</span></p>}
          {q.vat != null && <p className="flex justify-between text-muted"><span>{tl("vat")}</span><span>{formatMoney(q.vat)}</span></p>}
          <p className="display mt-1 flex justify-between text-2xl"><span>{tl("gross")}</span><span>{formatPriceRange(q.gross, q.grossMax)}</span></p>
          {q.grossMax != null && <p className="mt-1 text-[13px] text-muted">{tv("rangeNote")}</p>}
        </div>
      )}
    </>
  );

  return (
    <>
      {open.map((q) => (
        <Card key={q.id} id={`wycena-${q.version}`} className="border-red/70">
          <Eyebrow className="mb-3">{q.type === "initial" ? t("c_title") : t("c_additionalTitle")}</Eyebrow>
          <div className="space-y-4">
            <p className="text-lg">{q.type === "initial" ? t("c_lead") : t("c_additionalLead")}</p>
            {q.reason && <p className="whitespace-pre-line">{q.reason}</p>}
            {q.message && <p className="whitespace-pre-line text-muted">{q.message}</p>}
            {q.media.length > 0 && <Gallery items={q.media} />}
            <div>{lines(q)}</div>
            <p className="text-[15px] text-muted">{t("c_validUntil", { date: day(q.validUntil) })}</p>
            <ActionForm action={decideQuoteAction} submitLabel={t("c_accept")} variant="primary">
              <input type="hidden" name="quoteId" value={q.id} />
              <input type="hidden" name="decision" value="accept" />
            </ActionForm>
            <details className="group">
              <summary className={`${buttonClass("secondary", true)} cursor-pointer list-none`}>{t("c_reject")}</summary>
              <div className="mt-3">
                <ActionForm action={decideQuoteAction} submitLabel={t("c_reject")} variant="danger" confirm={t("c_rejectConfirm")}>
                  <input type="hidden" name="quoteId" value={q.id} />
                  <input type="hidden" name="decision" value="reject" />
                  <TextArea id={`reject-note-${q.id}`} name="note" label={t("c_rejectNote")} rows={2} />
                </ActionForm>
              </div>
            </details>
            <Link href={ask(q) as Route} className={buttonClass("ghost", true)}>{t("c_ask")}</Link>
          </div>
        </Card>
      ))}
      {past.length > 0 && (
        <Card>
          <Eyebrow className="mb-3">{t("c_history")}</Eyebrow>
          <ul className="divide-y divide-line text-[15px]">
            {past.map((q) => (
              <li key={q.id} className="py-3">
                <p className="flex justify-between gap-3">
                  <span className="font-semibold">{q.type === "initial" ? t("c_historyInitial") : t("c_historyAdditional")}</span>
                  {q.gross != null && <span className="shrink-0 tabular-nums">{formatPriceRange(q.gross, q.grossMax)}</span>}
                </p>
                <p className={q.status === "accepted" ? "text-success" : "text-muted"}>
                  {q.status === "accepted"
                    ? t("c_accepted", { date: formatDate(q.decidedAt) })
                    : q.status === "rejected"
                      ? t("c_rejected", { date: formatDate(q.decidedAt) })
                      : t("c_expired", { date: day(q.validUntil) })}
                </p>
                <p className="text-muted">{q.lines.map((l) => l.name).join(", ")}</p>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </>
  );
}

/** On a read-only link: a quote is waiting, the amounts need signing in. */
export async function QuoteWaitingNotice({ next }: { next: string }) {
  const t = await getTranslations("quotes");
  return (
    <Card className="border-red/70">
      <Eyebrow className="mb-3">{t("c_title")}</Eyebrow>
      <div className="space-y-4">
        <p>{t("c_lead")}</p>
        <Notice tone="info">{t("c_signInLead")}</Notice>
        <Link href={`/logowanie?next=${encodeURIComponent(next)}` as Route} className={buttonClass("primary", true)}>{t("c_signIn")}</Link>
      </div>
    </Card>
  );
}
