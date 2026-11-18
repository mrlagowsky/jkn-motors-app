import { asc } from "drizzle-orm";
import type { Metadata, Route } from "next";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { ActionForm } from "@/components/ui/action-form";
import { CountUp } from "@/components/ui/count-up";
import { buttonClass } from "@/components/ui/button-styles";
import { Checkbox, Field, Select, TextArea } from "@/components/ui/field";
import { Card, Notice, Page, ScreenHeader } from "@/components/ui/layout";
import { Tabs } from "@/components/ui/tabs";
import { warsawParts } from "@/lib/calendar";
import { formatDateTime, formatMoney } from "@/lib/format";
import { requireAdmin } from "@/server/auth/next";
import { eventDateLabel } from "@/server/campaigns/render";
import { audienceNames, campaignImages, campaignResults, contentHash, getCampaign, listSegments, previewCampaign } from "@/server/campaigns/service";
import { listCatalog } from "@/server/catalog/service";
import { db } from "@/server/db/client";
import { events } from "@/server/db/schema";
import { env } from "@/server/env";
import { isDomainError } from "@/server/errors";
import { getSettings } from "@/server/settings/service";
import { makeModelSuggestions } from "@/server/vehicles/service";
import { lifecycleAction, saveEventAction, saveScheduleAction, scheduleAction, testSendAction } from "../actions";
import { AudienceEditor } from "./audience-editor";
import { MessageEditor } from "./message-editor";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("campaigns");
  return { title: t("title") };
}

const STEPS = ["odbiorcy", "tresc", "termin", "podsumowanie", "wyniki"] as const;
type Step = (typeof STEPS)[number];

/** "YYYY-MM-DDTHH:MM" in Warsaw, for datetime-local inputs. */
function localInput(d: Date | null | undefined) {
  if (!d) return "";
  const p = warsawParts(d);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${p.year}-${pad(p.month)}-${pad(p.day)}T${pad(p.hour)}:${pad(p.minute)}`;
}

/** Campaign creator (spec §7): audience → message → schedule → review, then results. */
export default async function CampaignPage({ params, searchParams }: PageProps<"/admin/kampanie/[id]">) {
  const actor = await requireAdmin();
  const { id } = await params;
  const sp = await searchParams;
  let data;
  try {
    data = await getCampaign(actor, id);
  } catch (err) {
    if (isDomainError(err) && err.code === "not_found") notFound();
    throw err;
  }
  const { campaign: c, event } = data;
  const draft = c.status === "draft";
  const step: Step = STEPS.includes(sp.krok as Step) ? (sp.krok as Step) : draft ? "odbiorcy" : "wyniki";
  const t = await getTranslations("campaigns");
  const href = (s: Step) => `/admin/kampanie/${c.id}?krok=${s}`;

  return (
    <Page>
      <ScreenHeader
        eyebrow={`${t(`type_${c.type}`)} · ${t(`status_${c.status}`)}`}
        title={c.name}
        action={c.type === "event" && event ? <Link href={`/admin/kampanie/${c.id}/goscie` as Route} className={buttonClass("secondary")}>{t("guests")}</Link> : null}
      />
      <Tabs current={step} items={STEPS.map((s, i) => ({ key: s, label: `${i + 1}. ${t(`step_${s}`)}`, href: href(s) }))} />
      {step === "odbiorcy" && <AudienceStep id={c.id} />}
      {step === "tresc" && <MessageStep id={c.id} />}
      {step === "termin" && (
        <Card>
          <ActionForm action={saveScheduleAction} submitLabel={t("next")} variant="primary">
            <input type="hidden" name="id" value={c.id} />
            <fieldset disabled={!draft} className="space-y-4">
              <Select id="mode" name="mode" label={t("scheduleMode")} defaultValue={c.schedule.mode}>
                <option value="now">{t("scheduleNow")}</option>
                <option value="at">{t("scheduleAt")}</option>
                <option value="yearly">{t("scheduleYearly")}</option>
              </Select>
              <Field id="at" name="at" type="datetime-local" label={t("scheduleAtLabel")} defaultValue={c.schedule.at ? localInput(new Date(c.schedule.at)) : ""} />
              <div className="grid grid-cols-2 gap-3">
                <Field id="monthDay" name="monthDay" placeholder="MM-DD" label={t("scheduleMonthDay")} defaultValue={c.schedule.monthDay ?? ""} />
                <Field id="time" name="time" type="time" label={t("scheduleTime")} defaultValue={c.schedule.time ?? "10:00"} />
              </div>
              <Field id="dailyLimit" name="dailyLimit" inputMode="numeric" label={t("dailyLimit")} hint={t("dailyLimitHint")} defaultValue={String(c.dailyLimit)} />
              <p className="text-[15px] text-muted">{t("quietNote")}</p>
            </fieldset>
          </ActionForm>
        </Card>
      )}
      {step === "podsumowanie" && <ReviewStep id={c.id} />}
      {step === "wyniki" && <ResultsStep id={c.id} />}
      {step === "tresc" && c.type === "event" && event && (
        <Card className="mt-6">
          <h2 className="heading mb-3 text-lg">{t("eventTitle")}</h2>
          <ActionForm action={saveEventAction} submitLabel={t("saveEvent")}>
            <input type="hidden" name="eventId" value={event.id} />
            <input type="hidden" name="campaignId" value={c.id} />
            <Field id="title" name="title" label={t("eventName")} defaultValue={event.title} />
            <div className="grid gap-3 sm:grid-cols-2">
              <Field id="startsAt" name="startsAt" type="datetime-local" label={t("eventStarts")} defaultValue={localInput(event.startsAt)} />
              <Field id="endsAt" name="endsAt" type="datetime-local" label={t("eventEnds")} defaultValue={localInput(event.endsAt)} />
            </div>
            <Field id="place" name="place" label={t("eventPlace")} defaultValue={event.place} />
            <TextArea id="description" name="description" label={t("eventDescription")} rows={4} defaultValue={event.description ?? ""} />
            <div className="grid gap-3 sm:grid-cols-2">
              <Field id="capacity" name="capacity" inputMode="numeric" label={t("eventCapacity")} hint={t("eventCapacityHint")} defaultValue={event.capacity?.toString() ?? ""} />
              <Field id="plusOnesAllowed" name="plusOnesAllowed" inputMode="numeric" label={t("eventPlusOnes")} defaultValue={String(event.plusOnesAllowed)} />
              <Field id="rsvpDeadline" name="rsvpDeadline" type="datetime-local" label={t("eventDeadline")} defaultValue={localInput(event.rsvpDeadline)} />
              <Field id="vipEarlyAccessUntil" name="vipEarlyAccessUntil" type="datetime-local" label={t("eventEarly")} hint={t("eventEarlyHint")} defaultValue={localInput(event.vipEarlyAccessUntil)} />
            </div>
            <Checkbox id="vipOnly" name="vipOnly" label={t("eventVipOnly")} defaultChecked={event.vipOnly} />
          </ActionForm>
        </Card>
      )}
    </Page>
  );
}

async function AudienceStep({ id }: { id: string }) {
  const actor = await requireAdmin();
  const [{ campaign: c }, preview, catalog, segments, suggestions, evs] = await Promise.all([
    getCampaign(actor, id),
    previewCampaign(actor, id),
    listCatalog(),
    listSegments(actor),
    makeModelSuggestions(),
    db.select({ id: events.id, title: events.title }).from(events).orderBy(asc(events.startsAt)),
  ]);
  // People added or removed by hand — here and in the saved segments the editor can load.
  const manual = [c.filter, ...segments.map((s) => s.filter)].flatMap((f) => [...(f.include ?? []), ...(f.exclude ?? [])]);
  const names = await audienceNames(actor, manual);
  return (
    <AudienceEditor
      campaignId={id}
      initial={c.filter}
      initialPreview={preview}
      locked={c.status !== "draft"}
      options={{
        categories: catalog.categories.map((x) => ({ id: x.id, name: x.name })),
        actions: catalog.actions.filter((a) => a.active).map((a) => ({ id: a.id, name: a.namePl })),
        events: evs.map((e) => ({ id: e.id, name: e.title })),
        segments,
        makes: suggestions.makes,
        names,
      }}
    />
  );
}

async function MessageStep({ id }: { id: string }) {
  const actor = await requireAdmin();
  const [{ campaign: c, event }, images, catalog, sms] = await Promise.all([getCampaign(actor, id), campaignImages(actor, id), listCatalog(), getSettings("sms")]);
  return (
    <MessageEditor
      campaignId={id}
      type={c.type}
      eventDateSample={event ? eventDateLabel(event.startsAt) : "sobota 14.06.2027, 10:00"}
      locked={c.status !== "draft"}
      initial={{ channels: c.channels, deliveryMode: c.deliveryMode, content: c.content, extras: c.extras }}
      images={images}
      actions={catalog.actions.filter((a) => a.active).map((a) => ({ id: a.id, name: a.namePl }))}
      linkSample={`${env().APP_URL.replace(/\/$/, "")}/s/${"x".repeat(22)}`}
      pricePerPartGrosze={sms.pricePerPartGrosze}
    />
  );
}

async function ReviewStep({ id }: { id: string }) {
  const actor = await requireAdmin();
  const t = await getTranslations("campaigns");
  const [{ campaign: c }, p] = await Promise.all([getCampaign(actor, id), previewCampaign(actor, id)]);
  const tested = !!c.testSentAt && c.testHash === contentHash(c);
  const when =
    c.schedule.mode === "now" ? t("scheduleNow") : c.schedule.mode === "at" ? `${t("scheduleAt")}: ${c.schedule.at ? formatDateTime(new Date(c.schedule.at)) : "—"}` : `${t("scheduleYearly")}: ${c.schedule.monthDay ?? "—"} ${c.schedule.time ?? ""}`;
  const days = p.recipients ? Math.ceil(p.recipients / c.dailyLimit) : 0;
  return (
    <div className="space-y-6">
      <Card>
        <dl className="space-y-2">
          <div><dt className="label text-muted">{t("audience")}</dt><dd>{t("countMatched", { n: p.matched })} · {t("countLine", { sms: p.perChannel.sms, email: p.perChannel.email, push: p.perChannel.push })}</dd></div>
          {Object.keys(p.skipped).length > 0 && <div><dt className="label text-muted">{t("skippedTitle")}</dt><dd>{Object.entries(p.skipped).map(([k, n]) => `${t(`skip.${k}`)}: ${n}`).join(" · ")}</dd></div>}
          <div><dt className="label text-muted">{t("estimatedCostTitle")}</dt><dd>{p.estimatedCostGrosze != null ? formatMoney(p.estimatedCostGrosze) : t("costUnknown")}{p.smsParts ? ` · ${t("smsPartsMax", { n: p.smsParts })}` : ""}</dd></div>
          <div><dt className="label text-muted">{t("scheduleTitle")}</dt><dd>{when} · {t("spread", { limit: c.dailyLimit, days })}</dd></div>
          <div><dt className="label text-muted">{t("channels")}</dt><dd>{c.channels.map((ch) => t(`channel_${ch}`)).join(", ") || "—"} · {t(c.deliveryMode === "one_channel" ? "modeOne" : "modeAll")}</dd></div>
        </dl>
      </Card>
      {p.issues.length > 0 && <Notice tone="danger">{p.issues.map((i) => t(`issue_${i}`)).join(" ")}</Notice>}
      {p.tone.length > 0 && <Notice tone="warning">{t("toneWarning", { words: p.tone.join(", ") })}</Notice>}
      {c.status === "draft" ? (
        <>
          <Card>
            <p className="mb-3 text-[15px] text-muted">{tested ? t("testDone", { date: formatDateTime(c.testSentAt!) }) : t("testRequired")}</p>
            <ActionForm action={testSendAction} submitLabel={t("testSend")}>
              <input type="hidden" name="id" value={c.id} />
            </ActionForm>
          </Card>
          <Card>
            <p className="mb-3 text-[15px] text-muted">{t("sendHint")}</p>
            <ActionForm action={scheduleAction} submitLabel={t("send")} variant="primary" confirm={t("sendConfirm", { n: p.recipients })}>
              <input type="hidden" name="id" value={c.id} />
            </ActionForm>
          </Card>
        </>
      ) : (
        <Notice tone="info">{t("alreadyScheduled")}</Notice>
      )}
    </div>
  );
}

async function ResultsStep({ id }: { id: string }) {
  const actor = await requireAdmin();
  const t = await getTranslations("campaigns");
  const [{ campaign: c }, r] = await Promise.all([getCampaign(actor, id), campaignResults(actor, id)]);
  const tiles: [string, string | number][] = [
    [t("rRecipients"), r.recipients],
    [t("rDelivered"), r.delivered],
    [t("rQueued"), r.queued],
    [t("rFailed"), r.failed],
    [t("rOpens"), r.opens],
    [t("rClicks"), r.clicks],
    [t("rRequests"), r.requests],
    [t("rVisits"), r.visitsFollowed],
    [t("rOptOuts"), r.optOuts],
    [t("rCost"), r.smsCostGrosze != null ? formatMoney(r.smsCostGrosze) : "—"],
  ];
  return (
    <div className="space-y-6">
      {c.nextRunAt && <Notice tone="info">{t("nextRun", { date: formatDateTime(c.nextRunAt) })}</Notice>}
      <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        {tiles.map(([label, value]) => (
          <Card as="li" key={label}>
            <p className="display text-3xl">{typeof value === "number" ? <CountUp value={value} /> : value}</p>
            <p className="mt-1 text-[15px] text-muted">{label}</p>
          </Card>
        ))}
      </ul>
      {Object.keys(r.rsvps).length > 0 && <p>{t("rRsvps")}: {Object.entries(r.rsvps).map(([k, n]) => `${t(`rsvp_${k}`)} ${n}`).join(" · ")}</p>}
      {Object.keys(r.skipped).length > 0 && <p className="text-[15px] text-muted">{t("skippedTitle")}: {Object.entries(r.skipped).map(([k, n]) => `${t(`skip.${k}`)}: ${n}`).join(" · ")}</p>}
      <div className="flex flex-wrap gap-2">
        {c.status === "sending" && <LifecycleButton id={c.id} op="pause" label={t("pause")} />}
        {c.status === "paused" && <LifecycleButton id={c.id} op="resume" label={t("resume")} />}
        {["scheduled", "paused", "sending"].includes(c.status) && <LifecycleButton id={c.id} op="cancel" label={t("cancel")} confirm={t("cancelConfirm")} />}
        <LifecycleButton id={c.id} op="duplicate" label={t("duplicate")} />
      </div>
    </div>
  );
}

async function LifecycleButton({ id, op, label, confirm }: { id: string; op: string; label: string; confirm?: string }) {
  return (
    <ActionForm action={lifecycleAction} submitLabel={label} variant={op === "cancel" ? "danger" : "secondary"} block={false} confirm={confirm} className="inline-block">
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="op" value={op} />
    </ActionForm>
  );
}
