import Link from "next/link";
import type { ReactNode } from "react";
import { Logo } from "@/components/brand/logo";
import { UploadTray } from "@/components/media/upload-tray";
import { StaffNav } from "@/components/nav/staff-nav";
import { requireStaff } from "@/server/auth/next";
import { hasCapability } from "@/server/authz/capabilities";

/** Staff experience: same app, own phones, admins see an extra "Administracja" area (spec §9). */
export default async function StaffLayout({ children }: { children: ReactNode }) {
  const actor = await requireStaff();
  return (
    <>
      <header className="mx-auto flex max-w-3xl items-center justify-between px-4 pt-[max(1rem,env(safe-area-inset-top))] sm:px-6">
        <Link href="/szukaj" aria-label="JKN Motors — Szukaj">
          <Logo variant="compact" width={110} alt="" />
        </Link>
        <span className="label text-muted">{actor.user.firstName}</span>
      </header>
      {children}
      <UploadTray />
      <StaffNav canCreateCustomers={hasCapability(actor.user, "customers.create")} />
    </>
  );
}
