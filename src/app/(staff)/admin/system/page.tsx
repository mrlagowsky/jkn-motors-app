import type { Metadata, Route } from "next";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import type { ReactNode } from "react";
import { ActionForm } from "@/components/ui/action-form";
import { Card, Notice, Page, ScreenHeader, SectionTitle } from "@/components/ui/layout";
import { formatDateTime } from "@/lib/format";
import { requireAdmin } from "@/server/auth/next";
import { systemStatus, type Level } from "@/server/system/status";
import { backupNowAction, sendTestAction } from "./actions";
import { agoParts, formatBytes } from "./format";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("admin.system");
  return { title: t("title") };
}

const DOT: Record<Level, string> = { ok: "bg-success", warning: "bg-warning", error: "bg-danger" };
const TEXT: Record<Level, string> = { ok: "text-success", warning: "text-warning", error: "text-danger" };
const TONE = { ok: "success", warning: "warning", error: "danger" } as const;

/** One finding: a coloured dot (the level is also spelled out for screen readers), the text, and what to do. */
function Item({ level, label, children, fix, fixLabel }: { level: Level; label: string; children: ReactNode; fix?: ReactNode; fixLabel: string }) {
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

function Section({ title, level, levelLabel, children }: { title: string; level: Level; levelLabel: string; children: ReactNode }) {
  return (
    <Card>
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

/**
 * Stan systemu (admin): is the worker alive, can messages leave, is there a
 * recent backup, is the database and configuration in order, how much disk
 * is left — each with what to do in plain words (src/server/system/status.ts).
 */
export default async function SystemStatusPage() {
  const actor = await requireAdmin();
  const t = await getTranslations("admin.system");
  const ta = await getTranslations("admin");
  const s = await systemStatus(actor);
  const nowMs = s.at.getTime();
  const ago = (d: Date | string) => {
    const { key, n } = agoParts(nowMs - new Date(d).getTime());
    return t(key, { n });
  };
  const level = (l: Level) => t(`levels.${l}`);
  const item = { fixLabel: t("fix") };
  const hb = s.worker.heartbeat;
  const m = s.database.migrations;

  const backupText = (() => {
    const last = s.backup.last;
    switch (s.backup.problem) {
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

  return (
    <Page>
      <ScreenHeader eyebrow={ta("title")} title={t("title")} lead={t("lead")} />
      <div className="space-y-6">
        <Notice tone={TONE[s.level]} role="status">
          <p className="font-bold">{t(`overall.${s.level}`)}</p>
          <p className="text-[15px] text-muted">{t("checkedAt", { date: formatDateTime(s.at) })}</p>
        </Notice>
        {s.demo ? <Notice tone="info">{t("demo")}</Notice> : !s.live ? <Notice tone="info">{t("dev")}</Notice> : null}

        <Section title={t("workerTitle")} level={s.worker.level} levelLabel={level(s.worker.level)}>
          <p className="mb-1 text-[15px] text-muted">{t("workerLead")}</p>
          <ul>
            <Item level={s.worker.level} label={level(s.worker.level)} fix={t("workerFix")} {...item}>
              {!hb ? t("workerNever") : s.worker.alive ? t("workerAlive", { ago: ago(hb.at) }) : t("workerDown", { ago: ago(hb.at) })}
            </Item>
            {hb ? (
              <li className="pb-2 pl-[22px] text-[15px] text-muted">
                {t("workerSince", { date: formatDateTime(new Date(hb.startedAt)), host: hb.host, version: hb.version })}
              </li>
            ) : null}
            {s.versions.worker && s.versions.worker !== s.versions.app ? (
              <Item level="warning" label={level("warning")} {...item}>
                {t("workerVersion", { worker: s.versions.worker })}
              </Item>
            ) : null}
          </ul>
        </Section>

        <Section title={t("messagesTitle")} level={s.messages.level} levelLabel={level(s.messages.level)}>
          <ul>
            {s.messages.channels.map((c) => {
              const provider = t(`providers.${c.provider}`);
              const fix = c.channel === "sms" ? t("fixSms") : c.channel === "email" ? t("fixEmail") : t("fixPush");
              return (
                <Item key={c.channel} level={c.level} label={level(c.level)} fix={c.testMode ? t("fixSmsTest") : fix} {...item}>
                  <span className="font-semibold">{t(`channels.${c.channel}`)}:</span>{" "}
                  {!c.live
                    ? t("channelOff")
                    : c.fake
                      ? t("channelDev", { provider })
                      : c.from
                        ? t("channelFrom", { provider, from: c.from })
                        : t("channelLive", { provider })}
                  {c.testMode ? ` ${t("smsTestMode")}` : ""}
                </Item>
              );
            })}
            {s.messages.overdue.count > 0 && s.messages.overdue.oldest ? (
              <Item level={s.messages.overdueLevel} label={level(s.messages.overdueLevel)} fix={t("queueOverdueFix")} {...item}>
                {t("queueOverdue", { count: s.messages.overdue.count, since: formatDateTime(s.messages.overdue.oldest) })}
              </Item>
            ) : (
              <Item level="ok" label={level("ok")} {...item}>
                {t("queueOk")}
              </Item>
            )}
            {s.messages.failedUnhandled > 0 ? (
              <Item level="warning" label={level("warning")} {...item}>
                {t("failedCount", { count: s.messages.failedUnhandled })}{" "}
                <Link href={"/do-kontaktu?tab=problemy" as Route} className="font-semibold underline underline-offset-4 hover:text-red2">
                  {t("failedLink")}
                </Link>
              </Item>
            ) : null}
          </ul>
          <p className="mt-3 mb-3 text-[15px] text-muted">{t("testHint")}</p>
          <div className="grid gap-3 sm:grid-cols-2">
            <ActionForm action={sendTestAction} submitLabel={t("testSms")}>
              <input type="hidden" name="channel" value="sms" />
            </ActionForm>
            <ActionForm action={sendTestAction} submitLabel={t("testEmail")}>
              <input type="hidden" name="channel" value="email" />
            </ActionForm>
          </div>
        </Section>

        <Section title={t("backupTitle")} level={s.backup.level} levelLabel={level(s.backup.level)}>
          <ul>
            <Item level={s.backup.level} label={level(s.backup.level)} fix={t("backupFix")} {...item}>
              {backupText}
            </Item>
          </ul>
          <p className="text-[15px] text-muted">
            {s.backup.dailyAt === "off" ? t("backupScheduleOff") : t("backupSchedule", { time: s.backup.dailyAt, keep: s.backup.keep })}
          </p>
          <p className="text-[15px] break-all text-muted">{t("backupDir", { dir: s.backup.dir })}</p>
          <h3 className="label mt-4 mb-2 text-muted">{t("backupFiles")}</h3>
          {s.backup.files.length === 0 ? (
            <p className="text-[15px] text-muted">{t("backupNoFiles")}</p>
          ) : (
            <ul className="divide-y divide-line rounded-card border border-line">
              {s.backup.files.map((f) => (
                <li key={f.file} className="flex flex-wrap items-baseline justify-between gap-x-4 px-4 py-2 text-[15px]">
                  <span className="min-w-0 break-all">{f.file}</span>
                  <span className="shrink-0 text-muted tabular-nums">
                    {formatDateTime(new Date(f.at))} · {formatBytes(f.bytes)}
                  </span>
                </li>
              ))}
            </ul>
          )}
          <p className="mt-3 text-[15px] text-muted">{t("backupCopyHint")}</p>
          <div className="mt-4 space-y-2">
            {!s.worker.alive ? <p className="text-[15px] text-warning">{t("backupWorkerDown")}</p> : null}
            <ActionForm action={backupNowAction} submitLabel={t("backupNow")} />
          </div>
        </Section>

        <Section title={t("dbTitle")} level={s.database.level} levelLabel={level(s.database.level)}>
          <ul>
            {!m ? (
              <Item level="warning" label={level("warning")} {...item}>
                {t("migrationsUnknown")}
              </Item>
            ) : (
              <>
                {m.issues.map((issue) => (
                  <Item
                    key={`${issue.code}-${issue.detail}`}
                    level={issue.level}
                    label={level(issue.level)}
                    fix={issue.code === "database_newer" || issue.code === "unknown_migration" ? t("migrationsNewerFix") : t("migrationsBrokenFix")}
                    {...item}
                  >
                    {t.has(`migrationIssues.${issue.code}`) ? t(`migrationIssues.${issue.code}`) : issue.detail}
                  </Item>
                ))}
                {m.pending.length > 0 ? (
                  <Item level="error" label={level("error")} fix={t("migrationsPendingFix")} {...item}>
                    {t("migrationsPending", { list: m.pending.join(", ") })}
                  </Item>
                ) : m.issues.length === 0 ? (
                  <Item level="ok" label={level("ok")} {...item}>
                    {t("migrationsOk", { tag: m.current ?? "—" })}
                  </Item>
                ) : null}
              </>
            )}
            {s.database.keyCheck === "mismatch" ? (
              <Item level="error" label={level("error")} fix={t("keyMismatchFix")} {...item}>
                {t("keyMismatch")}
              </Item>
            ) : s.database.keyCheck === "missing" ? (
              <Item level="warning" label={level("warning")} fix={t("keyMissingFix")} {...item}>
                {t("keyMissing")}
              </Item>
            ) : (
              <Item level="ok" label={level("ok")} {...item}>
                {t("keyOk")}
              </Item>
            )}
          </ul>
          {s.database.sizeBytes != null ? <p className="text-[15px] text-muted">{t("dbSize", { size: formatBytes(s.database.sizeBytes) })}</p> : null}
        </Section>

        <Section title={t("storageTitle")} level={worst(s.storage.level, s.media.level)} levelLabel={level(worst(s.storage.level, s.media.level))}>
          <ul>
            <Item level={s.storage.level} label={level(s.storage.level)} fix={t("diskFix")} {...item}>
              {s.storage.disk
                ? t("diskFree", { free: formatBytes(s.storage.disk.freeBytes), total: formatBytes(s.storage.disk.totalBytes) })
                : t("diskUnknown")}
              {s.storage.level !== "ok" && s.storage.disk ? ` ${t("diskLow")}` : ""}
            </Item>
            {s.media.ffmpeg === null ? null : s.media.ffmpeg ? (
              <Item level="ok" label={level("ok")} {...item}>
                {t("ffmpegOk")}
              </Item>
            ) : (
              <Item level="warning" label={level("warning")} fix={t("ffmpegFix")} {...item}>
                {t("ffmpegMissing")}
              </Item>
            )}
            {s.media.stuck > 0 ? (
              <Item level="error" label={level("error")} fix={t("mediaStuckFix")} {...item}>
                {t("mediaStuck", { count: s.media.stuck })}
              </Item>
            ) : null}
            {s.media.failed7d > 0 ? (
              <Item level="warning" label={level("warning")} {...item}>
                {t("mediaFailed", { count: s.media.failed7d })}
              </Item>
            ) : null}
          </ul>
          <p className="text-[15px] break-all text-muted">{t("storageRoot", { dir: s.storage.root })}</p>
          <p className="text-[15px] text-muted">
            {s.storage.usedBytes != null && s.storage.measuredAt
              ? t("storageUsed", { size: formatBytes(s.storage.usedBytes), date: formatDateTime(s.storage.measuredAt) })
              : t("storageNotMeasured")}
          </p>
        </Section>

        <Section title={t("configTitle")} level={s.config.level} levelLabel={level(s.config.level)}>
          <ul>
            {s.config.problems.length === 0 ? (
              <Item level="ok" label={level("ok")} {...item}>
                {t("configOk")}
              </Item>
            ) : (
              s.config.problems.map((p) => (
                <Item key={p.code} level={p.level} label={level(p.level)} {...item}>
                  {t.has(`problems.${p.code}`) ? t(`problems.${p.code}`) : p.detail}
                </Item>
              ))
            )}
          </ul>
          {s.config.problems.length > 0 ? <p className="text-[15px] text-muted">{t("configFix")}</p> : null}
        </Section>

        <Section title={t("jobsTitle")} level={s.jobs.level} levelLabel={level(s.jobs.level)}>
          <ul>
            {s.jobs.dailyRunLate && hb ? (
              <Item level="warning" label={level("warning")} fix={t("dailyLateFix")} {...item}>
                {t("dailyLate")}
              </Item>
            ) : null}
            {s.jobs.runs.length === 0 ? (
              <li className="py-2 text-muted">{t("jobsNone")}</li>
            ) : (
              s.jobs.runs.map((r) => {
                const key = `jobs.${r.name.replace(/\./g, "_")}`;
                const date = formatDateTime(r.startedAt);
                return (
                  <Item key={r.name} level={r.error ? "warning" : "ok"} label={level(r.error ? "warning" : "ok")} {...item}>
                    <span className="font-semibold">{t.has(key) ? t(key) : r.name}:</span>{" "}
                    {r.error ? t("jobFailed", { date, error: r.error }) : r.finishedAt ? t("jobOk", { date }) : t("jobRunning", { date })}
                  </Item>
                );
              })
            )}
          </ul>
        </Section>

        <Section title={t("versionTitle")} level="ok" levelLabel={level("ok")}>
          <p className="text-[15px] text-muted">
            {t("versionLine", { app: s.versions.app, node: s.versions.node, postgres: s.versions.postgres ?? "—" })}
          </p>
        </Section>
      </div>
    </Page>
  );
}

function worst(a: Level, b: Level): Level {
  return a === "error" || b === "error" ? "error" : a === "warning" || b === "warning" ? "warning" : "ok";
}
