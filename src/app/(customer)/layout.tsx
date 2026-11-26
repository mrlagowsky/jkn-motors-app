import Link from "next/link";
import type { ReactNode } from "react";
import { Logo } from "@/components/brand/logo";
import { CustomerNav } from "@/components/nav/customer-nav";
import { requireCustomer } from "@/server/auth/next";
import { unreadCount } from "@/server/customers/queries";

/**
 * Customer experience. Customers never load staff code: this layout only
 * imports customer components (spec §13). Each page re-checks the session too,
 * because layouts don't re-run on client navigation.
 */
export default async function CustomerLayout({ children }: { children: ReactNode }) {
  const actor = await requireCustomer();
  const unread = await unreadCount(actor.user.id);
  return (
    <>
      <header className="mx-auto flex max-w-3xl items-center justify-center px-4 pt-[max(1rem,env(safe-area-inset-top))] sm:px-6">
        <Link href="/garaz" aria-label="JKN Motors — Garaż">
          <Logo variant="compact" width={110} alt="" />
        </Link>
      </header>
      {children}
      <CustomerNav unread={unread} />
    </>
  );
}
