import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { ActionForm } from "@/components/ui/action-form";
import { buttonClass } from "@/components/ui/button-styles";
import { Card, EmptyState, Page, ScreenHeader } from "@/components/ui/layout";
import { formatDateTime } from "@/lib/format";
import { formatPhone } from "@/lib/identity";
import { requireAdmin } from "@/server/auth/next";
import { getCampaign } from "@/server/campaigns/service";
import { isDomainError } from "@/server/errors";
import { guestList } from "@/server/events/service";
import { arrivedAction } from "../../actions";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("campaigns");
  return { title: t("guests") };
}

/** Guest list (spec §7): statuses, guests, cars, export, and arrivals ticked at the door. */
export default async function GuestsPage({ params }: PageProps<"/admin/kampanie/[id]/goscie">) {
  const actor = await requireAdmin();
  const { id } = await params;
  let data;
  try {
    data = await getCampaign(actor, id);
  } catch (err) {
    if (isDomainError(err) && err.code === "not_found") notFound();
    throw err;
  }
  if (!data.event) notFound();
  const t = await getTranslations("campaigns");
  const rows = await guestList(actor, data.event.id);
  const yes = rows.filter((r) => r.rsvp.status === "yes");
  const places = yes.reduce((n, r) => n + 1 + r.rsvp.guests, 0);
  const arrived = yes.filter((r) => r.rsvp.checkedInAt).reduce((n, r) => n + 1 + r.rsvp.guests, 0);
  return (
    <Page>
      <ScreenHeader
        eyebrow={formatDateTime(data.event.startsAt)}
        title={data.event.title}
        lead={t("guestsLead", { places, capacity: data.event.capacity ?? "∞", arrived, waitlist: rows.filter((r) => r.rsvp.status === "waitlist").length })}
        action={<a href={`/admin/kampanie/${id}/goscie/csv`} className={buttonClass("secondary")} download>CSV</a>}
      />
      {rows.length === 0 ? (
        <EmptyState>{t("guestsEmpty")}</EmptyState>
      ) : (
        <ul className="space-y-3">
          {rows.map((r) => (
            <Card as="li" key={r.rsvp.id} className={r.rsvp.checkedInAt ? "border-success/60" : ""}>
              <p className="label mb-1 text-muted">
                {t(`rsvp_${r.rsvp.status}`)}
                {r.rsvp.guests ? ` · +${r.rsvp.guests}` : ""}
                {r.vip ? " · VIP" : ""}
              </p>
              <p className="text-lg font-bold">{`${r.customer.firstName} ${r.customer.lastName}`.trim()}</p>
              <p className="text-[15px] text-muted">
                {[r.customer.phone ? formatPhone(r.customer.phone) : null, r.vehicle?.make ? `${r.vehicle.make} ${r.vehicle.model}` : null].filter(Boolean).join(" · ")}
              </p>
              {r.rsvp.status === "yes" && (
                <div className="mt-3">
                  <ActionForm action={arrivedAction} submitLabel={r.rsvp.checkedInAt ? t("undoArrived") : t("arrived")} variant={r.rsvp.checkedInAt ? "ghost" : "primary"}>
                    <input type="hidden" name="rsvpId" value={r.rsvp.id} />
                    <input type="hidden" name="campaignId" value={id} />
                    <input type="hidden" name="arrived" value={r.rsvp.checkedInAt ? "0" : "1"} />
                  </ActionForm>
                </div>
              )}
            </Card>
          ))}
        </ul>
      )}
    </Page>
  );
}
