import { getTranslations } from "next-intl/server";
import { formatDate } from "@/lib/format";

/**
 * Readings card: "Ostatnie pytanie o przebieg: 12.05.2027 — bez odpowiedzi"
 * (or "— odpowiedź 13.05.2027": the first reading the customer entered since).
 * Nothing when the car was never asked.
 */
export async function MileageQuestionLine({
  askedAt,
  readings,
}: {
  askedAt: Date | null;
  readings: { readAt: Date; source: "visit" | "staff" | "customer" }[];
}) {
  if (!askedAt) return null;
  const t = await getTranslations("vehicleIntervals");
  const answers = readings.filter((r) => r.source === "customer" && r.readAt >= askedAt);
  const answer = answers.length ? answers.reduce((a, b) => (a.readAt <= b.readAt ? a : b)) : null;
  return (
    <p className="mt-3 border-t border-line pt-3 text-[15px] text-muted">
      {t("mileageAsked", {
        date: formatDate(askedAt),
        status: answer ? t("mileageAnswered", { date: formatDate(answer.readAt) }) : t("mileageNoAnswer"),
      })}
    </p>
  );
}
