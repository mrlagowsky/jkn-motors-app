import path from "node:path";
import type { Metadata, Route } from "next";
import { getTranslations } from "next-intl/server";
import type { ReactNode } from "react";
import { ActionForm } from "@/components/ui/action-form";
import { ButtonLink } from "@/components/ui/button";
import { Card, Notice, Page, ScreenHeader, SectionTitle } from "@/components/ui/layout";
import { formatDateTime } from "@/lib/format";
import { requireAdmin } from "@/server/auth/next";
import { addMinutes, now } from "@/server/clock";
import { getSettings } from "@/server/settings/service";
import { backupOverview, type BackupFolderView } from "@/server/system/status";
import { backupNowAction } from "../actions";
import { formatBytes } from "../format";
import { BackupResult, Section, SystemTabs } from "../ui";
import { BackupConfigForm } from "./backup-config-form";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("admin.system.tabs");
  return { title: t("backups") };
}

/** The usual default when the daily backup is off, so switching it on starts from a night-time hour. */
const DEFAULT_TIME = "02:30";
const BACK_AFTER_STEP_UP = "/admin/system/kopie#ustawienia";
/** The Task Scheduler task that runs `npm run serve` (scripts/windows/install-autostart.ps1, docs/INSTALL.md §8). */
const STOP_TASK = 'Stop-ScheduledTask "JKN Motors"';
const START_TASK = 'Start-ScheduledTask "JKN Motors"';

/** A command to type on the server, selectable in one tap. */
function Command({ children }: { children: string }) {
  return (
    <pre className="my-2 overflow-x-auto rounded-[10px] border border-line bg-bg3 px-4 py-3 text-[15px] whitespace-pre-wrap break-all select-all">
      <code>{children}</code>
    </pre>
  );
}

function SummaryRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="py-2">
      <dt className="label text-muted">{label}</dt>
      <dd className="break-all">{children}</dd>
    </div>
  );
}

/** One backup folder: where, free space, and every backup in it with "Pobierz". */
async function FolderCard({ title, folder, copy }: { title: string; folder: BackupFolderView; copy: "glowna" | "dodatkowa" }) {
  const t = await getTranslations("admin.system.kopie");
  return (
    <Card>
      <SectionTitle>{title}</SectionTitle>
      <p className="text-[15px] break-all text-muted">{t("folder", { dir: folder.dir })}</p>
      <p className="mb-3 text-[15px] text-muted">
        {folder.disk ? t("diskFree", { free: formatBytes(folder.disk.freeBytes), total: formatBytes(folder.disk.totalBytes) }) : t("diskUnknown")}
      </p>
      {!folder.readable ? (
        <Notice tone="warning">{t("unreadable")}</Notice>
      ) : folder.files.length === 0 ? (
        <p className="text-[15px] text-muted">{t("noFiles")}</p>
      ) : (
        <ul className="divide-y divide-line rounded-card border border-line">
          {folder.files.map((f) => {
            const date = formatDateTime(new Date(f.at));
            return (
              <li key={f.file} className="flex items-center justify-between gap-3 py-1 pr-2 pl-4 text-[15px]">
                <div className="min-w-0">
                  <p className="tabular-nums">{date}</p>
                  <p className="break-all text-muted tabular-nums">
                    {formatBytes(f.bytes)} · {f.file}
                  </p>
                </div>
                {/* A plain link: the route answers with the file (or sends to the 2FA confirmation first). */}
                <a
                  href={`/admin/system/kopie/pobierz?plik=${encodeURIComponent(f.file)}&kopia=${copy}`}
                  aria-label={t("downloadLabel", { date })}
                  className="inline-flex min-h-touch shrink-0 items-center px-3 font-semibold underline underline-offset-4 hover:text-red2"
                >
                  {t("download")}
                </a>
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}

/**
 * Panel techniczny → Kopie zapasowe (admin): the last backup and its second
 * copy, the settings (folder, how many, daily time, second-copy folder; 2FA
 * to change), both folders with their backups to download, and how to restore
 * or move to another computer (a command on the server, never a button).
 */
export default async function BackupsPage() {
  const actor = await requireAdmin();
  const t = await getTranslations("admin.system");
  const tk = await getTranslations("admin.system.kopie");
  const ta = await getTranslations("admin");
  const [o, auth] = await Promise.all([backupOverview(actor), getSettings("auth")]);
  // The service checks this again on save; here it only decides between the form and "Zmień ustawienia".
  const stepUpFresh = !!actor.mfaAt && addMinutes(actor.mfaAt, auth.stepUpMinutes) >= now();
  const c = o.config;
  const level = t(`levels.${o.level}`);
  const newest = o.main.files[0] ?? null;
  const newestPath = path.join(c.dir, newest?.file ?? "jkn-backup-….tar.gz");

  return (
    <Page>
      <ScreenHeader eyebrow={ta("title")} title={t("title")} lead={tk("lead")} />
      <SystemTabs current="kopie" />
      <div className="space-y-6">
        <Section title={tk("lastTitle")} level={o.level} levelLabel={level}>
          <BackupResult last={o.last} verdict={o.verdict} mirrorDir={c.mirrorDir} />
          <p className="mt-2 text-[15px] text-muted">
            {c.dailyAt === "off" ? t("backupScheduleOff") : t("backupSchedule", { time: c.dailyAt, keep: c.keep })}
          </p>
          <div className="mt-4 space-y-2">
            {!o.workerAlive ? <p className="text-[15px] text-warning">{t("backupWorkerDown")}</p> : null}
            <ActionForm action={backupNowAction} submitLabel={t("backupNow")} />
          </div>
        </Section>

        <Card id="ustawienia">
          <SectionTitle>{tk("settingsTitle")}</SectionTitle>
          <p className="mb-2 text-[15px] text-muted">{tk("settingsLead")}</p>
          <p className="mb-4 text-[15px] text-muted">
            {c.source === "env"
              ? tk("sourceEnv")
              : o.updatedByName
                ? tk("sourcePanel", { date: formatDateTime(c.updatedAt ? new Date(c.updatedAt) : null), name: o.updatedByName })
                : tk("sourcePanelNoName", { date: formatDateTime(c.updatedAt ? new Date(c.updatedAt) : null) })}
          </p>
          {o.mirrorSameDisk ? (
            <div className="mb-4">
              <Notice tone="warning">{tk("sameDisk")}</Notice>
            </div>
          ) : null}
          {stepUpFresh ? (
            <BackupConfigForm
              initial={{
                dir: c.dir,
                keep: c.keep,
                auto: c.dailyAt !== "off",
                dailyAt: c.dailyAt === "off" ? DEFAULT_TIME : c.dailyAt,
                mirrorDir: c.mirrorDir ?? "",
                mirrorKeep: c.mirrorKeep,
              }}
            />
          ) : (
            <>
              <dl className="mb-4 divide-y divide-line">
                <SummaryRow label={tk("summaryDir")}>{c.dir}</SummaryRow>
                <SummaryRow label={tk("summaryKeep")}>{c.keep}</SummaryRow>
                <SummaryRow label={tk("summarySchedule")}>{c.dailyAt === "off" ? tk("summaryOff") : tk("summaryDailyAt", { time: c.dailyAt })}</SummaryRow>
                <SummaryRow label={tk("summaryMirror")}>
                  {c.mirrorDir ? tk("summaryMirrorValue", { dir: c.mirrorDir, keep: c.mirrorKeep }) : tk("summaryOff")}
                </SummaryRow>
              </dl>
              <ButtonLink
                href={`/zespol/potwierdz?next=${encodeURIComponent(BACK_AFTER_STEP_UP)}` as Route}
                variant="secondary"
                block
                aria-describedby="settings-step-up"
              >
                {tk("stepUpButton")}
              </ButtonLink>
              <p id="settings-step-up" className="mt-2 text-[15px] text-muted">
                {tk("stepUpHint")}
              </p>
            </>
          )}
        </Card>

        <FolderCard title={tk("mainTitle")} folder={o.main} copy="glowna" />
        {o.mirror ? (
          <FolderCard title={tk("mirrorTitle")} folder={o.mirror} copy="dodatkowa" />
        ) : (
          <Card>
            <SectionTitle>{tk("mirrorTitle")}</SectionTitle>
            <p className="text-[15px] text-muted">{tk("mirrorOff")}</p>
          </Card>
        )}
        <p className="text-[15px] text-muted">{tk("downloadHint")}</p>

        <Card>
          <SectionTitle>{tk("restoreTitle")}</SectionTitle>
          <p className="mb-4 text-[15px] text-muted">{tk("restoreLead")}</p>
          <h3 className="heading mb-2 text-lg">{tk("restoreHereTitle")}</h3>
          <ol className="mb-6 list-decimal space-y-3 pl-5 text-[15px]">
            <li>
              {tk("restoreHere1")}
              <Command>{STOP_TASK}</Command>
            </li>
            <li>
              {tk("restoreHere2")}
              <Command>{`npm run db:restore -- "${newestPath}" --replace`}</Command>
            </li>
            <li>
              {tk("restoreHere3")}
              <Command>{START_TASK}</Command>
            </li>
          </ol>
          <h3 className="heading mb-2 text-lg">{tk("moveTitle")}</h3>
          <ol className="list-decimal space-y-3 pl-5 text-[15px]">
            <li>
              {tk("move1")}
              <Command>{`${STOP_TASK}\nnpm run db:backup`}</Command>
            </li>
            <li>{tk("move2")}</li>
            <li>
              {tk("move3")}
              <Command>{`npm run db:restore -- "${newestPath}"`}</Command>
            </li>
            <li>{tk("move4")}</li>
          </ol>
        </Card>
      </div>
    </Page>
  );
}
