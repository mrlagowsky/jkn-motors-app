"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useTranslations } from "next-intl";
import { useEffect, useRef, useState } from "react";
import { MoreIcon, PhoneIcon, PlusIcon, SearchIcon, WrenchIcon } from "@/components/ui/icons";

const ITEMS = [
  { href: "/szukaj", key: "search", Icon: SearchIcon },
  { href: "/warsztat", key: "workshop", Icon: WrenchIcon },
  { href: "/do-kontaktu", key: "toContact", Icon: PhoneIcon },
  { href: "/wiecej", key: "more", Icon: MoreIcon },
] as const;

/**
 * Staff bottom navigation: Szukaj · W warsztacie · Do kontaktu · Więcej, with
 * a "+" button for New customer, New visit and Quick photo (spec §9). Sits in
 * the lower third, within thumb reach.
 */
export function StaffNav({ canCreateCustomers }: { canCreateCustomers: boolean }) {
  const t = useTranslations("nav.staff");
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    const onClick = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("mousedown", onClick);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("mousedown", onClick);
    };
  }, [open]);

  const left = ITEMS.slice(0, 2);
  const right = ITEMS.slice(2);
  const item = ({ href, key, Icon }: (typeof ITEMS)[number]) => {
    const active =
      pathname === href ||
      pathname.startsWith(`${href}/`) ||
      (href === "/wiecej" && pathname.startsWith("/admin")) ||
      // The Terminarz is a tab of "W warsztacie".
      (href === "/warsztat" && pathname.startsWith("/terminarz"));
    return (
      <Link
        key={href}
        href={href}
        aria-current={active ? "page" : undefined}
        className={`relative flex min-h-[64px] flex-col items-center justify-center gap-1 text-[12px] font-semibold transition-colors ${
          active ? "text-ink" : "text-muted hover:text-ink"
        }`}
      >
        {active && <span aria-hidden="true" className="jkn-underline-center absolute top-0 h-[3px] w-8 bg-red" />}
        <Icon />
        {t(key)}
      </Link>
    );
  };

  return (
    <div className="fixed inset-x-0 bottom-0 z-40 border-t border-line bg-bg/95 pb-[env(safe-area-inset-bottom)] backdrop-blur">
      <nav aria-label={t("label")} className="relative mx-auto grid max-w-3xl grid-cols-5 items-center">
        {left.map(item)}
        <div ref={menuRef} className="relative flex justify-center">
          <button
            type="button"
            aria-label={t("addMenu")}
            aria-expanded={open}
            aria-haspopup="menu"
            onClick={() => setOpen((v) => !v)}
            className="flex h-14 w-14 items-center justify-center rounded-full bg-red text-on-red shadow-lg transition-[background-color,transform] duration-150 hover:bg-red2 active:scale-95"
          >
            <PlusIcon className={`transition-transform duration-300 ease-[cubic-bezier(0.16,1,0.3,1)] ${open ? "rotate-45" : ""}`} />
          </button>
          {open && (
            <div role="menu" className="absolute bottom-[72px] left-1/2 w-64 -translate-x-1/2">
              <div className="jkn-pop overflow-hidden rounded-card border border-line bg-bg2 shadow-lg">
              {canCreateCustomers && (
                <Link
                  role="menuitem"
                  href="/nowy-klient"
                  onClick={() => setOpen(false)}
                  className="flex min-h-touch items-center px-4 font-semibold hover:bg-bg3"
                >
                  {t("newCustomer")}
                </Link>
              )}
              {/* New visit starts from the car: search, open it, "Nowa wizyta". */}
              {([
                ["newVisit", "/szukaj"],
                ["quickPhoto", "/szybkie-zdjecie"],
              ] as const).map(([k, href]) => (
                <Link
                  key={k}
                  role="menuitem"
                  href={href}
                  onClick={() => setOpen(false)}
                  className="flex min-h-touch items-center border-t border-line px-4 font-semibold hover:bg-bg3"
                >
                  {t(k)}
                </Link>
              ))}
              </div>
            </div>
          )}
        </div>
        {right.map(item)}
      </nav>
    </div>
  );
}
