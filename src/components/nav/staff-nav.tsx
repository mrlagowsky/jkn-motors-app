"use client";

import type { Route } from "next";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useTranslations } from "next-intl";
import { useEffect, useRef, useState, type ComponentType, type SVGProps } from "react";
import { CameraIcon, MoreIcon, PhoneIcon, PlusIcon, SearchIcon, TasksIcon, WrenchIcon } from "@/components/ui/icons";

type NavItem = { href: string; key: string; Icon: ComponentType<SVGProps<SVGSVGElement>>; also?: string[] };

/** Office view (admins, office employees): Szukaj · W warsztacie · [+] · Do kontaktu · Więcej. */
const OFFICE_ITEMS: NavItem[] = [
  { href: "/szukaj", key: "search", Icon: SearchIcon },
  // The Terminarz is a tab of "W warsztacie".
  { href: "/warsztat", key: "workshop", Icon: WrenchIcon, also: ["/terminarz"] },
  { href: "/do-kontaktu", key: "toContact", Icon: PhoneIcon },
  { href: "/wiecej", key: "more", Icon: MoreIcon, also: ["/admin"] },
];

/** Workshop view (owner feedback 26.11.2026): Zadania · Szukaj · [Przyjmij auto] · Zdjęcie · Więcej. */
const WORKSHOP_ITEMS: NavItem[] = [
  { href: "/zadania", key: "tasks", Icon: TasksIcon, also: ["/wizyty", "/pojazdy"] },
  { href: "/szukaj", key: "search", Icon: SearchIcon },
  { href: "/szybkie-zdjecie", key: "photo", Icon: CameraIcon },
  { href: "/wiecej", key: "more", Icon: MoreIcon },
];

const under = (pathname: string, href: string) => pathname === href || pathname.startsWith(`${href}/`);

/**
 * Staff bottom navigation in the lower third, within thumb reach (spec §9).
 * The red centre button: in the workshop view it goes straight to "Przyjmij
 * auto" (/przyjecie); in the office view it opens a menu with "Przyjmij auto"
 * first, then "Umów wizytę", "Nowy klient" (customers.create) and "Szybkie zdjęcie".
 */
export function StaffNav({ mode, canCreateCustomers }: { mode: "workshop" | "office"; canCreateCustomers: boolean }) {
  const t = useTranslations("nav.staff");
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    // pointerdown also fires on iOS for taps on non-clickable areas (mousedown doesn't).
    const onPointer = (e: PointerEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onPointer);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onPointer);
    };
  }, [open]);

  const items = mode === "workshop" ? WORKSHOP_ITEMS : OFFICE_ITEMS;
  const left = items.slice(0, 2);
  const right = items.slice(2);
  const checkInActive = under(pathname, "/przyjecie");

  const item = ({ href, key, Icon, also = [] }: NavItem) => {
    const active = under(pathname, href) || also.some((p) => under(pathname, p));
    return (
      <Link
        key={href}
        href={href as Route}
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

  const centreClass = `flex h-14 w-14 items-center justify-center rounded-full bg-red text-on-red shadow-lg transition-[background-color,transform] duration-150 hover:bg-red2 active:scale-95 ${
    checkInActive ? "ring-2 ring-ink/70 ring-offset-2 ring-offset-bg" : ""
  }`;

  return (
    <div className="fixed inset-x-0 bottom-0 z-40 border-t border-line bg-bg/95 pb-[env(safe-area-inset-bottom)] backdrop-blur">
      <nav aria-label={t("label")} className="relative mx-auto grid max-w-3xl grid-cols-5 items-center">
        {left.map(item)}
        {mode === "workshop" ? (
          <div className="relative flex justify-center">
            <Link href="/przyjecie" aria-label={t("checkIn")} aria-current={checkInActive ? "page" : undefined} className={centreClass}>
              <PlusIcon />
            </Link>
          </div>
        ) : (
          <div ref={menuRef} className="relative flex justify-center">
            <button
              type="button"
              aria-label={t("addMenu")}
              aria-expanded={open}
              aria-haspopup="menu"
              onClick={() => setOpen((v) => !v)}
              className={centreClass}
            >
              <PlusIcon className={`transition-transform duration-300 ease-[cubic-bezier(0.16,1,0.3,1)] ${open ? "rotate-45" : ""}`} />
            </button>
            {open && (
              <div role="menu" className="absolute bottom-[72px] left-1/2 w-64 -translate-x-1/2">
                <div className="jkn-pop overflow-hidden rounded-card border border-line bg-bg2 shadow-lg">
                  {/* Check-in first: the most frequent action; /przyjecie lists arrivals and finds the car (F9). */}
                  {(
                    [
                      ["newVisit", "/przyjecie", true],
                      // A customer on the phone: find the car and give a date (owner 22.12.2026).
                      ["book", "/terminarz/umow", true],
                      ["newCustomer", "/nowy-klient", canCreateCustomers],
                      ["quickPhoto", "/szybkie-zdjecie", true],
                    ] as const
                  )
                    .filter(([, , shown]) => shown)
                    .map(([k, href], i) => (
                      <Link
                        key={k}
                        role="menuitem"
                        href={href}
                        onClick={() => setOpen(false)}
                        className={`flex min-h-touch items-center px-4 font-semibold hover:bg-bg3 ${i > 0 ? "border-t border-line" : ""}`}
                      >
                        {t(k)}
                      </Link>
                    ))}
                </div>
              </div>
            )}
          </div>
        )}
        {right.map(item)}
      </nav>
    </div>
  );
}
