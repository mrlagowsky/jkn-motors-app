import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { EmptyState, Page, ScreenHeader } from "@/components/ui/layout";
import { requireStaff } from "@/server/auth/next";
import { isWorkshopView } from "@/server/authz/capabilities";
import { workshopBoard } from "@/server/visits/queries";
import { QuickPhoto } from "./quick-photo";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("quickPhoto");
  return { title: t("title") };
}

const STAGE: Record<string, string> = { checked_in: "intake", diagnosing: "diagnosis", quality_check: "done", ready: "done" };

export default async function QuickPhotoPage() {
  const actor = await requireStaff();
  const t = await getTranslations("quickPhoto");
  const rows = await workshopBoard(actor);
  const workshop = isWorkshopView(actor.user);
  return (
    <Page>
      <ScreenHeader title={t("title")} lead={t("lead")} />
      {rows.length === 0 ? (
        <EmptyState>{t("empty")}</EmptyState>
      ) : (
        <QuickPhoto
          cars={rows.map((r) => ({
            visitId: r.id,
            vehicleId: r.vehicleId,
            label: `${r.make} ${r.model}`,
            // Workshop view: the plate only (no customer names on this screen).
            sub: (workshop ? [r.plate] : [r.plate, `${r.customerFirst} ${r.customerLast}`.trim()]).filter(Boolean).join(" · "),
            stage: STAGE[r.status] ?? "in_progress",
          }))}
        />
      )}
    </Page>
  );
}
