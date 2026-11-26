import Link from "next/link";
import { getTranslations } from "next-intl/server";
import type { ReactNode } from "react";
import { Logo } from "@/components/brand/logo";
import { UploadTray } from "@/components/media/upload-tray";
import { StaffNav } from "@/components/nav/staff-nav";
import { homeFor, requireStaff } from "@/server/auth/next";
import { hasCapability, isWorkshopView } from "@/server/authz/capabilities";

/**
 * Staff experience: same app, own phones, admins see an extra "Administracja" area (spec §9).
 * The logo sits in the centre of the header (F2): a three-column grid keeps it centred
 * whatever the width of the name on the right; the left cell is room for a back button.
 */
export default async function StaffLayout({ children }: { children: ReactNode }) {
  const actor = await requireStaff();
  const t = await getTranslations("nav.staff");
  const workshop = isWorkshopView(actor.user);
  return (
    <>
      <header className="mx-auto grid max-w-3xl grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-2 px-4 pt-[max(1rem,env(safe-area-inset-top))] sm:px-6">
        <span aria-hidden="true" />
        <Link href={homeFor(actor.user)} aria-label={t("homeLink")} className="justify-self-center">
          <Logo variant="compact" width={110} alt="" />
        </Link>
        <span className="label min-w-0 justify-self-end truncate text-muted">{actor.user.firstName}</span>
      </header>
      {children}
      <UploadTray />
      <StaffNav mode={workshop ? "workshop" : "office"} canCreateCustomers={hasCapability(actor.user, "customers.create")} />
    </>
  );
}
