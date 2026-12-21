import type { Route } from "next";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { ActionForm } from "@/components/ui/action-form";
import { buttonClass } from "@/components/ui/button-styles";
import { Field } from "@/components/ui/field";
import { Card, EmptyState, Notice } from "@/components/ui/layout";
import { formatDate, formatKm, formatMoney, formatPriceRange } from "@/lib/format";
import { rangeTopOf } from "@/lib/money";
import type { Actor } from "@/server/authz/actor";
import { hasCapability } from "@/server/authz/capabilities";
import { quickAddActions } from "@/server/visits/items";
import { editReasonRequired } from "@/server/visits/rules";
import { closeBackfillAction, deleteItemAction } from "./actions";
import { QuotePanel } from "./quote-panel";
import { nameOfFrom, type VisitData, type VisitQuoteData } from "./visit-data";

/**
 * Tab "Pozycje": "Dodaj pozycje" (several at once) and quick-add chips, the
 * pozycje with costs (costs.view; "bez ceny" when none was entered), totals,
 * the quotes panel and — on an open historic entry — "Zakończ wpis
 * historyczny" below its pozycje. `simple`: the workshop view (no quotes).
 */
export async function ItemsTab({
  actor,
  data,
  quoteData,
  canSendInitial,
  canSendAdditional,
  simple = false,
}: {
  actor: Actor;
  data: VisitData;
  quoteData: VisitQuoteData;
  canSendInitial: boolean;
  canSendAdditional: boolean;
  simple?: boolean;
}) {
  const t = await getTranslations("visit");
  const tl = await getTranslations("labels");
  const tq = await getTranslations("quotes");
  const { visit, items, totals, canSeeCosts, media, names } = data;
  const quick = await quickAddActions();
  const nameOf = nameOfFrom(names);
  const locked = !!visit.lockedAt;
  // A cancelled zlecenie takes no pozycje; a closed one only with records.edit_closed.
  const editable = visit.status !== "cancelled" && (!locked || hasCapability(actor.user, "records.edit_closed"));
  const deleteNeedsReason = editReasonRequired({ locked, isBackfill: visit.isBackfill, change: "delete" });
  const openQuotes = quoteData.quotes.filter((q) => q.status === "sent");
  const openInitial = openQuotes.find((q) => q.type === "initial");
  const lockedItemIds = new Set(openQuotes.flatMap((q) => q.lines.map((l) => l.itemId)));
  // F4: 0 grosze = no price entered; the customer sees no amount then.
  const nothingPriced = !!totals && items.length > 0 && totals.gross === 0;

  return (
    <div className="space-y-5">
      {openInitial && <Notice tone="info">{tq("lockedNote")}</Notice>}
      {editable && !openInitial && (
        <>
          <Link href={`/wizyty/${visit.id}/pozycje/nowa` as Route} className={buttonClass("primary", true)}>
            {t("addItem")}
          </Link>
          {quick.length > 0 && (
            <div>
              <p className="label mb-2 text-muted">{t("quickAdd")}</p>
              <div className="flex flex-wrap gap-2">
                {quick.map((a) => (
                  <Link
                    key={a.id}
                    href={`/wizyty/${visit.id}/pozycje/nowa?akcja=${a.id}` as Route}
                    className="inline-flex min-h-touch items-center rounded-full border border-line px-4 text-[15px] font-semibold hover:border-muted"
                  >
                    + {a.namePl}
                  </Link>
                ))}
              </div>
            </div>
          )}
        </>
      )}
      {items.length === 0 ? (
        <EmptyState>{t("itemsEmpty")}</EmptyState>
      ) : (
        <ul className="space-y-3">
          {items.map((i) => (
            <Card as="li" key={i.id} className={i.approvalStatus === "declined" ? "opacity-60" : i.approvalStatus === "pending" ? "border-warning/60" : ""}>
              <p className="label mb-1 flex justify-between gap-2 text-muted">
                <span>{tl(`kinds.${i.kind}`)}</span>
                {canSeeCosts &&
                  (i.grossGrosze > 0 ? (
                    <span className={i.approvalStatus === "declined" ? "line-through" : ""}>
                      {formatPriceRange(i.grossGrosze, i.grossMaxGrosze)} {tl("gross")}
                      {i.priceEstimated ? ` · ${tl("estimated")}` : ""}
                    </span>
                  ) : (
                    <span className="normal-case tracking-normal text-muted/80">{t("noPrice")}</span>
                  ))}
              </p>
              {i.approvalStatus !== "approved" && (
                <p className={`mb-1 text-[13px] font-semibold ${i.approvalStatus === "pending" ? "text-warning" : "text-muted"}`}>
                  {tq(i.approvalStatus === "pending" ? "pendingBadge" : "declinedBadge")}
                </p>
              )}
              <p className="font-bold">{i.name}</p>
              {i.component && <p>{i.component}</p>}
              {i.description && <p className="text-muted">{i.description}</p>}
              {i.parts.length > 0 && (
                <p className="text-[15px] text-muted">{i.parts.map((p) => `${p.qty}× ${p.name}${p.brand ? ` (${p.brand})` : ""}${p.partNo ? ` ${p.partNo}` : ""}`).join(", ")}</p>
              )}
              <p className="mt-1 text-[13px] text-muted">
                {[
                  i.performedBy ? t("performedBy", { name: nameOf(i.performedBy), date: formatDate(i.performedAt) }) : null,
                  i.torqueConfirmed ? t("torque") : null,
                  i.extraApproval
                    ? i.extraApproval.method === "in_scope"
                      ? t("inApprovedScope", { name: nameOf(i.extraApproval.employeeId) })
                      : t("extraApproval", { method: tl(`approvalMethods.${i.extraApproval.method}`) })
                    : null,
                  i.visibleToCustomer ? null : t("hiddenFromCustomer"),
                  i.nextDueDate || i.nextDueKm ? `→ ${[i.nextDueDate?.split("-").reverse().join("."), i.nextDueKm != null ? formatKm(i.nextDueKm) : null].filter(Boolean).join(" / ")}` : null,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </p>
              {editable && !openInitial && !lockedItemIds.has(i.id) && (
                <div className="mt-3 flex flex-wrap gap-2">
                  <Link href={`/wizyty/${visit.id}/pozycje/${i.id}` as Route} className={buttonClass("secondary")}>{t("edit")}</Link>
                  <Link href={`/wizyty/${visit.id}/pozycje/nowa?z=${i.id}` as Route} className={buttonClass("secondary")}>{t("duplicate")}</Link>
                  <ActionForm action={deleteItemAction} submitLabel={t("delete")} variant="ghost" block={false} confirm={t("deleteConfirm")} className="flex flex-wrap items-end gap-2">
                    <input type="hidden" name="itemId" value={i.id} />
                    {deleteNeedsReason && <Field id={`reason-${i.id}`} name="editReason" label={t("editReason")} />}
                  </ActionForm>
                </div>
              )}
            </Card>
          ))}
        </ul>
      )}
      {nothingPriced ? (
        <p className="text-muted">{t("noPrices")}</p>
      ) : totals ? (
        items.length > 0 && (
          <Card>
            <p className="flex justify-between"><span>{t("totals")} {tl("net")}</span><span>{formatMoney(totals.net)}</span></p>
            <p className="flex justify-between text-muted"><span>{tl("vat")}</span><span>{formatMoney(totals.vat)}</span></p>
            <p className="display mt-2 flex justify-between text-2xl"><span>{tl("gross")}</span><span>{formatPriceRange(totals.gross, rangeTopOf(items.filter((i) => i.approvalStatus === "approved")))}</span></p>
          </Card>
        )
      ) : (
        items.length > 0 && <p className="text-muted">{t("costsHidden")}</p>
      )}
      {!visit.isBackfill && !simple && (
        <QuotePanel
          visitId={visit.id}
          canSendInitial={canSendInitial}
          canSendAdditional={canSendAdditional}
          canEdit={hasCapability(actor.user, "costs.edit")}
          canSeeCosts={quoteData.canSeeCosts}
          next={quoteData.next}
          quotes={quoteData.quotes}
          names={quoteData.names}
          media={media}
        />
      )}
      {/* Below the pozycje, with a confirm (owner feedback 26.11.2026): closing is the last step, not the first button. */}
      {visit.isBackfill && !locked && items.length > 0 && (
        <Card>
          <p className="mb-4 text-[15px] text-muted">{t("closeBackfillHint")}</p>
          <ActionForm action={closeBackfillAction} submitLabel={t("closeBackfill")} confirm={t("closeBackfillConfirm")}>
            <input type="hidden" name="id" value={visit.id} />
          </ActionForm>
        </Card>
      )}
    </div>
  );
}
