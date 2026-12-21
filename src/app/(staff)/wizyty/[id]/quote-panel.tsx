/* eslint-disable @next/next/no-img-element -- signed private media URLs */
import { getTranslations } from "next-intl/server";
import { Eyebrow } from "@/components/brand/speed-lines";
import { ActionForm } from "@/components/ui/action-form";
import { Select, TextArea } from "@/components/ui/field";
import { Card, Collapsible, Notice } from "@/components/ui/layout";
import { formatDate, formatDateTime, formatPriceRange } from "@/lib/format";
import type { QuoteLine } from "@/server/db/schema";
import type { Quote } from "@/server/quotes/service";
import { quoteDecisionAction, sendQuoteAction, withdrawQuoteAction } from "./actions";

type Media = { id: string; type: string; stage: string | null; thumbUrl: string | null; caption: string | null; visibleToCustomer: boolean; status: string };
/** `totals` is null for staff without costs.view (quotesForStaff blanks the money). */
type Next = { lines: QuoteLine[]; totals: { net: number; vat: number; gross: number; grossMax: number | null } | null; hiddenWithCost?: number };

const day = (d: string) => d.split("-").reverse().join(".");

/**
 * "Wycena dla klienta" on the Pozycje tab (phase 3, US-S04): send the items
 * as a quote, watch the customer's decision, record one given by phone,
 * withdraw to change it, and the history of every version. Amounts only for
 * staff with costs.view (spec §2).
 */
export async function QuotePanel({
  visitId,
  canSendInitial,
  canSendAdditional,
  canEdit,
  canSeeCosts,
  next,
  quotes,
  names,
  media,
}: {
  visitId: string;
  canSendInitial: boolean;
  canSendAdditional: boolean;
  /** costs.edit: sending a quote is pricing. */
  canEdit: boolean;
  /** costs.view: the amounts are shown. */
  canSeeCosts: boolean;
  next: { initial: Next; additional: Next };
  quotes: Quote[];
  names: Map<string, { firstName: string; role: string }>;
  media: Media[];
}) {
  const t = await getTranslations("quotes");
  const tl = await getTranslations("labels");
  const open = quotes.filter((q) => q.status === "sent");
  const openInitial = open.find((q) => q.type === "initial");
  const openAdditional = open.filter((q) => q.type === "additional");
  const shareable = media.filter((m) => m.visibleToCustomer && m.status === "ready");

  const lineList = (lines: QuoteLine[]) => (
    <ul className="divide-y divide-line">
      {lines.map((l) => (
        <li key={l.itemId} className="flex justify-between gap-3 py-2 text-[15px]">
          <span className="min-w-0">
            <span className="font-semibold">{l.name}</span>
            {l.component ? <span className="text-muted"> · {l.component}</span> : null}
          </span>
          {canSeeCosts &&
            (l.grossGrosze > 0 ? (
              <span className="shrink-0 text-right tabular-nums">
                {formatPriceRange(l.grossGrosze, l.grossMaxGrosze)}
                {l.priceEstimated && <span className="block text-[12px] text-muted">{tl("estimated")}</span>}
              </span>
            ) : (
              <span className="shrink-0 text-muted">{t("noPrice")}</span>
            ))}
        </li>
      ))}
    </ul>
  );

  // F4: 0 grosze = no price. Only derived when the amounts are visible (masked money is 0 too).
  const unpriced = (n: Next) => (n.totals ? n.lines.filter((l) => l.grossGrosze === 0).length : 0);
  const sendable = (n: Next) => !n.totals || n.totals.gross > 0;

  const total = (n: Next) =>
    !n.totals ? (
      <p className="text-[15px] text-muted">{t("amountsHidden")}</p>
    ) : n.totals.gross === 0 ? (
      <Notice tone="warning">{t("noPriceWarning")}</Notice>
    ) : (
      <>
        <p className="display flex justify-between text-2xl">
          <span>{tl("gross")}</span>
          <span>{formatPriceRange(n.totals.gross, n.totals.grossMax)}</span>
        </p>
        {unpriced(n) > 0 && <p className="text-[15px] text-muted">{t("someUnpriced", { n: unpriced(n) })}</p>}
      </>
    );

  const mediaPicker = (preselect: (m: Media) => boolean) =>
    shareable.length > 0 && (
      <fieldset>
        <legend className="label mb-2 text-muted">{t("media")}</legend>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
          {shareable.map((m) => (
            <label key={m.id} className="flex cursor-pointer items-center gap-2 rounded-media border border-line p-2 hover:border-muted">
              <input type="checkbox" name="media" value={m.id} defaultChecked={preselect(m)} className="h-5 w-5 shrink-0 accent-[var(--red)]" />
              {m.thumbUrl ? <img src={m.thumbUrl} alt="" className="h-12 w-16 rounded object-cover" /> : <span className="h-12 w-16 rounded bg-bg3" />}
              <span className="min-w-0 truncate text-[13px] text-muted">{m.type === "video" ? t("video") : t("photo")}</span>
            </label>
          ))}
        </div>
      </fieldset>
    );

  const openCard = (q: Quote) => (
    <div key={q.id} className="space-y-3">
      <Notice tone="info">
        {canSeeCosts && q.grossGrosze > 0
          ? t("waiting", { date: formatDateTime(q.sentAt), name: names.get(q.sentBy)?.firstName ?? "", until: day(q.validUntil), amount: formatPriceRange(q.grossGrosze, q.grossMaxGrosze) })
          : t("waitingNoAmount", { date: formatDateTime(q.sentAt), name: names.get(q.sentBy)?.firstName ?? "", until: day(q.validUntil) })}
      </Notice>
      {q.reason && <p className="text-[15px]"><span className="text-muted">{t("reason")}: </span>{q.reason}</p>}
      {lineList(q.lines)}
      <Collapsible open={false} label={t("recordDecision")}>
        <ActionForm action={quoteDecisionAction} submitLabel={t("saveDecision")}>
          <input type="hidden" name="quoteId" value={q.id} />
          <div className="grid gap-3 sm:grid-cols-2">
            <Select id={`decision-${q.id}`} name="decision" label={t("decision")} defaultValue="accept">
              <option value="accept">{t("accepted")}</option>
              <option value="reject">{t("rejected")}</option>
            </Select>
            <Select id={`method-${q.id}`} name="method" label={t("method")} defaultValue="phone">
              {(["phone", "in_person", "sms"] as const).map((m) => (
                <option key={m} value={m}>{tl(`approvalMethods.${m}`)}</option>
              ))}
            </Select>
          </div>
          <TextArea id={`note-${q.id}`} name="note" label={t("note")} rows={2} />
        </ActionForm>
      </Collapsible>
      <ActionForm action={withdrawQuoteAction} submitLabel={t("withdraw")} variant="ghost" block={false} confirm={t("withdrawConfirm")}>
        <input type="hidden" name="quoteId" value={q.id} />
      </ActionForm>
    </div>
  );

  return (
    <div className="space-y-6">
      {(openInitial || canSendInitial) && (
        <Card id="wycena">
          <Eyebrow className="mb-3">{t("initialTitle")}</Eyebrow>
          {openInitial ? (
            openCard(openInitial)
          ) : next.initial.lines.length === 0 ? (
            <p className="text-muted">{t("noLines")}</p>
          ) : (
            <div className="space-y-4">
              <p className="text-[15px] text-muted">{t("initialLead")}</p>
              {lineList(next.initial.lines)}
              {total(next.initial)}
              {(next.initial.hiddenWithCost ?? 0) > 0 && <Notice tone="warning">{t("hiddenWithCost", { n: next.initial.hiddenWithCost ?? 0 })}</Notice>}
              {!sendable(next.initial) ? null : canEdit ? (
                <ActionForm action={sendQuoteAction} submitLabel={t("send")} variant="primary">
                  <input type="hidden" name="id" value={visitId} />
                  <input type="hidden" name="type" value="initial" />
                  {mediaPicker((m) => m.stage === "diagnosis")}
                  <TextArea id="quote-message" name="message" label={t("message")} hint={t("messageHint")} rows={3} />
                </ActionForm>
              ) : (
                <p className="text-[15px] text-muted">{t("needsCostsEdit")}</p>
              )}
            </div>
          )}
        </Card>
      )}

      {(openAdditional.length > 0 || (canSendAdditional && next.additional.lines.length > 0)) && (
        <Card id="wycena-dodatkowa" className="border-warning/60">
          <Eyebrow className="mb-3">{t("additionalTitle")}</Eyebrow>
          <div className="space-y-6">
            {openAdditional.map((q) => openCard(q))}
            {canSendAdditional && next.additional.lines.length > 0 && (
              <div className="space-y-4">
                <p className="text-[15px] text-muted">{t("additionalLead")}</p>
                {lineList(next.additional.lines)}
                {total(next.additional)}
                {!sendable(next.additional) ? null : canEdit ? (
                  <ActionForm action={sendQuoteAction} submitLabel={t("sendAdditional")} variant="primary">
                    <input type="hidden" name="id" value={visitId} />
                    <input type="hidden" name="type" value="additional" />
                    <TextArea id="quote-reason" name="reason" label={t("reason")} hint={t("reasonHint")} rows={2} />
                    {mediaPicker(() => false)}
                    <TextArea id="quote-message-2" name="message" label={t("message")} rows={2} />
                  </ActionForm>
                ) : (
                  <p className="text-[15px] text-muted">{t("needsCostsEdit")}</p>
                )}
              </div>
            )}
          </div>
        </Card>
      )}

      {quotes.length > 0 && (
        <Card>
          <Eyebrow className="mb-3">{t("historyTitle")}</Eyebrow>
          <ul className="divide-y divide-line text-[15px]">
            {quotes.map((q) => (
              <li key={q.id} className="py-3">
                <p className="flex flex-wrap justify-between gap-2">
                  <span className="font-semibold">
                    {t("versionLine", { version: q.version, type: t(`type_${q.type}`) })} · {t(`status_${q.status}`)}
                  </span>
                  {canSeeCosts && q.grossGrosze > 0 && <span className="tabular-nums">{formatPriceRange(q.grossGrosze, q.grossMaxGrosze)}</span>}
                </p>
                <p className="text-muted">{t("sentLine", { date: formatDateTime(q.sentAt), name: names.get(q.sentBy)?.firstName ?? "", until: formatDate(new Date(`${q.validUntil}T12:00:00Z`)) })}</p>
                {q.decision && (
                  <p className="text-muted">
                    {q.decision.method === "app"
                      ? t("decidedInApp", { date: formatDateTime(new Date(q.decision.at)) })
                      : t("decidedBy", { method: tl(`approvalMethods.${q.decision.method}`), name: names.get(q.decision.by)?.firstName ?? "", date: formatDateTime(new Date(q.decision.at)) })}
                    {q.decision.note ? ` · „${q.decision.note}”` : ""}
                    {q.decision.method === "app" && (q.decision.ip || q.decision.userAgent) ? (
                      <span className="block text-[13px]">{[q.decision.ip, q.decision.userAgent?.slice(0, 80)].filter(Boolean).join(" · ")}</span>
                    ) : null}
                  </p>
                )}
              </li>
            ))}
          </ul>
        </Card>
      )}
    </div>
  );
}
