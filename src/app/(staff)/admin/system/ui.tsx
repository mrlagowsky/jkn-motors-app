import { getTranslations } from "next-intl/server";
import type { ReactNode } from "react";
import { Card, SectionTitle } from "@/components/ui/layout";
import { Tabs } from "@/components/ui/tabs";
import { formatDateTime } from "@/lib/format";
import type { BackupLast } from "@/server/system/state";
import type { backupVerdict, Level } from "@/server/system/status";
import { formatBytes } from "./format";

/** Panel techniczny's building blocks, shared by the Stan and Kopie zapasowe tabs. */

export const DOT: Record<Level, string> = { ok: "bg-success", warning: "bg-warning", error: "bg-danger" };
export const TEXT: Record<Level, string> = { ok: "text-success", warning: "text-warning", error: "text-danger" };
export const TONE = { ok: "success", warning: "warning", error: "danger" } as const;

export function worst(...levels: Level[]): Level {
  return levels.includes("error") ? "error" : levels.includes("warning") ? "warning" : "ok";
}

/** One finding: a coloured dot (the level is also spelled out for screen readers), the text, and what to do. */
export function Item({ level, label, children, fix, fixLabel }: { level: Level; label: string; children: ReactNode; fix?: ReactNode; fixLabel: string }) {
  return (
    <li className="flex gap-3 py-2">
      <span aria-hidden="true" className={`mt-[7px] h-2.5 w-2.5 shrink-0 rounded-full ${DOT[level]}`} />
      <div className="min-w-0 flex-1">
        <p className="break-words">
          <span className="sr-only">{label}: </span>
          {children}
        </p>
        {fix && level !== "ok" ? (
          <p className="mt-1 text-[15px] text-muted">
            <span className="font-semibold text-ink">{fixLabel}</span> {fix}
          </p>
        ) : null}
      </div>
    </li>
  );
}

export function Section({ title, level, levelLabel, children, id }: { title: string; level: Level; levelLabel: string; children: ReactNode; id?: string }) {
  return (
    <Card id={id}>
      <div className="mb-2 flex flex-wrap items-baseline justify-between gap-x-4">
        <SectionTitle>{title}</SectionTitle>
        <span className={`inline-flex items-center gap-2 text-[13px] font-semibold ${TEXT[level]}`}>
          <span aria-hidden="true" className={`h-2.5 w-2.5 rounded-full ${DOT[level]}`} />
          {levelLabel}
        </span>
      </div>
      {children}
    </Card>
  );
}

/** The two tabs of Panel techniczny; each is its own URL. */
export async function SystemTabs({ current }: { current: "stan" | "kopie" }) {
  const t = await getTranslations("admin.system.tabs");
  return (
    <Tabs
      current={current}
      items={[
        { key: "stan", label: t("status"), href: "/admin/system" },
        { key: "kopie", label: t("backups"), href: "/admin/system/kopie" },
      ]}
    />
  );
}

/** The latest backup and its second copy, as findings. */
export async function BackupResult({
  last,
  verdict,
  mirrorDir,
}: {
  last: BackupLast | null;
  verdict: ReturnType<typeof backupVerdict>;
  /** The second-copy folder in effect (null: off). */
  mirrorDir: string | null;
}) {
  const t = await getTranslations("admin.system");
  const level = (l: Level) => t(`levels.${l}`);
  const fixLabel = t("fix");

  const text = (() => {
    switch (verdict.problem) {
      case "missing":
        return t("backupMissing");
      case "failed":
        return t("backupFailed", { date: formatDateTime(new Date(last!.at)), error: last!.error ?? "" });
      case "stale":
        return t("backupStale", { date: formatDateTime(new Date(last!.at)) });
      case "late":
        return t("backupLate", { date: formatDateTime(new Date(last!.at)) });
      default:
        return t("backupOk", { date: formatDateTime(new Date(last!.at)), size: last!.bytes != null ? formatBytes(last!.bytes) : "—" });
    }
  })();
  const mirror = last?.ok ? last.mirror : null;

  return (
    <>
      <ul>
        <Item level={verdict.level} label={level(verdict.level)} fix={t("backupFix")} fixLabel={fixLabel}>
          {text}
        </Item>
        {mirror ? (
          mirror.ok ? (
            <Item level="ok" label={level("ok")} fixLabel={fixLabel}>
              {t("backupMirrorOk", { dir: mirror.dir })}
            </Item>
          ) : (
            <Item level="warning" label={level("warning")} fix={t("backupMirrorFix")} fixLabel={fixLabel}>
              {t("backupMirrorFailed", { dir: mirror.dir, error: mirror.error ?? "" })}
            </Item>
          )
        ) : null}
      </ul>
      {!mirrorDir ? <p className="text-[15px] text-muted">{t("backupMirrorOff")}</p> : null}
    </>
  );
}
