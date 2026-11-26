import type { Route } from "next";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { ChevronRightIcon } from "@/components/ui/icons";
import { formatDate } from "@/lib/format";
import type { getCustomerCard } from "@/server/customers/service";

type PreviousCar = Awaited<ReturnType<typeof getCustomerCard>>["previousCars"][number];

/** "Wcześniejsze auta" on the customer card: cars detached from this customer or moved to someone else. */
export async function PreviousCars({ cars }: { cars: PreviousCar[] }) {
  const t = await getTranslations("vehicleOwner");
  return (
    <div className="mt-5">
      <p className="label mb-1 text-muted">{t("previousCars")}</p>
      <ul className="divide-y divide-line">
        {cars.map((c) => (
          <li key={c.id}>
            <Link href={`/pojazdy/${c.id}` as Route} className="flex min-h-touch items-center justify-between gap-3 py-2 text-muted hover:text-ink">
              <span>
                <span className="block font-semibold">{c.make} {c.model}{c.modelYear ? ` (${c.modelYear})` : ""}</span>
                <span className="block text-[15px]">{[c.plate, t("previousCarUntil", { date: formatDate(c.to) })].filter(Boolean).join(" · ")}</span>
              </span>
              <ChevronRightIcon className="shrink-0" />
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
