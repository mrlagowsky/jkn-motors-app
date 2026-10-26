import { useTranslations } from "next-intl";

const TONE: Record<string, string> = {
  checked_in: "border-info/60 text-info",
  diagnosing: "border-info/60 text-info",
  in_progress: "border-warning/60 text-warning",
  waiting_parts: "border-warning/60 text-warning",
  on_hold: "border-muted text-muted",
  quality_check: "border-info/60 text-info",
  ready: "border-success/70 text-success",
  delivered: "border-line text-muted",
  cancelled: "border-line text-muted line-through",
};

type StatusT = { (key: string): string; has(key: string): boolean };

/**
 * The status as staff say it. Customers keep the labels from
 * docs/spec/data/order-statuses.json ("Gotowe do odbioru", "Wydane"); the team
 * says "Prace zakończone" and "Auto oddane klientowi" (owner's request).
 */
export function staffStatusLabel(t: unknown, status: string): string {
  const tt = t as StatusT;
  return tt.has(`staff.${status}`) ? tt(`staff.${status}`) : tt(status);
}

/** Polish status label; `audience="customer"` uses the customer's wording. */
export function StatusChip({ status, className = "", audience = "staff" }: { status: string; className?: string; audience?: "staff" | "customer" }) {
  const t = useTranslations("statuses");
  return (
    <span className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-[13px] font-semibold normal-case tracking-normal ${TONE[status] ?? "border-line"} ${className}`}>
      {audience === "staff" ? staffStatusLabel(t, status) : t(status as "ready")}
    </span>
  );
}

const TIMELINE = ["checked_in", "diagnosing", "quote_pending", "in_progress", "quality_check", "ready", "delivered"] as const;

/**
 * The customer's status timeline: Polish labels, current step highlighted (spec §8).
 * The quote step shows only for visits that went through an online quote.
 */
export function StatusTimeline({ status, reached }: { status: string; reached: string[] }) {
  const t = useTranslations("statuses");
  const steps = TIMELINE.filter((s) => s !== "quote_pending" || status === s || reached.includes(s));
  const side = status === "waiting_parts" || status === "on_hold" ? status : null;
  const currentIndex = side ? steps.indexOf("in_progress") : steps.indexOf(status as (typeof TIMELINE)[number]);
  return (
    <ol className="space-y-0">
      {steps.map((s, i) => {
        const done = i < currentIndex || reached.includes(s) && i <= currentIndex;
        const current = i === currentIndex;
        return (
          <li key={s} className="flex items-stretch gap-3">
            <span className="flex flex-col items-center">
              <span
                aria-hidden="true"
                className={`mt-1.5 h-3 w-3 rounded-full border-2 ${current ? "border-red bg-red" : done ? "border-ink bg-ink" : "border-line"}`}
              />
              {i < steps.length - 1 && <span aria-hidden="true" className={`w-px flex-1 ${done ? "bg-ink" : "bg-line"}`} />}
            </span>
            <span className={`pb-4 ${current ? "font-bold text-ink" : done ? "text-ink" : "text-muted"}`}>
              {t(s)}
              {current && side && <span className="block text-[15px] font-semibold text-warning">{t(side)}</span>}
              {current && <span className="sr-only"> (teraz)</span>}
            </span>
          </li>
        );
      })}
    </ol>
  );
}
