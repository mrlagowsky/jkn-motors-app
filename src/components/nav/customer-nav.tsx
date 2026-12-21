"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useTranslations } from "next-intl";
import { CalendarIcon, CarIcon, ChatIcon, UserIcon } from "@/components/ui/icons";

const ITEMS = [
  { href: "/garaz", key: "garage", Icon: CarIcon },
  { href: "/terminy", key: "appointments", Icon: CalendarIcon },
  { href: "/wiadomosci", key: "messages", Icon: ChatIcon },
  { href: "/konto", key: "account", Icon: UserIcon },
] as const;

const CAR_PAGE = /^\/garaz\/([0-9a-f-]{36})(?:\/|$)/i;

/**
 * Bottom navigation: Garaż · Terminy · Wiadomości · Konto, plus the primary
 * "Umów wizytę" (spec §8). On a car's page it books that car, with what is
 * due pre-filled (owner 22.12.2026: one button instead of one per reminder).
 */
export function CustomerNav({ unread = 0 }: { unread?: number }) {
  const t = useTranslations("nav.customer");
  const pathname = usePathname();
  const car = CAR_PAGE.exec(pathname)?.[1];
  return (
    <div className="fixed inset-x-0 bottom-0 z-40 border-t border-line bg-bg/95 pb-[env(safe-area-inset-bottom)] backdrop-blur">
      <div className="mx-auto max-w-3xl px-4 pt-3">
        <Link
          href={car ? `/umow?auto=${car}` : "/umow"}
          className="flex min-h-touch w-full items-center justify-center rounded-full bg-red font-bold text-on-red transition-[background-color,transform] duration-150 hover:bg-red2 active:scale-[0.98]"
        >
          {t("book")}
        </Link>
      </div>
      <nav aria-label={t("label")} className="mx-auto grid max-w-3xl grid-cols-4">
        {ITEMS.map(({ href, key, Icon }) => {
          const active = pathname === href || pathname.startsWith(`${href}/`);
          return (
            <Link
              key={href}
              href={href}
              aria-current={active ? "page" : undefined}
              className={`relative flex min-h-[60px] flex-col items-center justify-center gap-1 text-[12px] font-semibold transition-colors ${
                active ? "text-ink" : "text-muted hover:text-ink"
              }`}
            >
              {active && <span aria-hidden="true" className="jkn-underline-center absolute top-0 h-[3px] w-8 bg-red" />}
              <span className="relative">
                <Icon />
                {key === "messages" && unread > 0 && (
                  <span className="absolute -top-1 -right-2 min-w-4 rounded-full bg-red px-1 text-center text-[10px] leading-4 text-on-red">
                    {unread > 9 ? "9+" : unread}
                  </span>
                )}
              </span>
              {t(key)}
            </Link>
          );
        })}
      </nav>
    </div>
  );
}
