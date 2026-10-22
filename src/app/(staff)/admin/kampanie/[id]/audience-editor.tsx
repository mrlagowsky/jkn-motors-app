"use client";

import { useTranslations } from "next-intl";
import { useEffect, useRef, useState, useTransition } from "react";
import { Eyebrow } from "@/components/brand/speed-lines";
import { Button } from "@/components/ui/button";
import { Checkbox, Field, Select } from "@/components/ui/field";
import { Card, Notice } from "@/components/ui/layout";
import { formatMoney } from "@/lib/format";
import type { AudienceFilter } from "@/server/db/schema";
import type { CampaignPreview } from "@/server/campaigns/service";
import { audienceCountAction, customerSearchAction, saveDraftAction, saveSegmentAction } from "../actions";

type Option = { id: string; name: string };
const list = (s: string) => s.split(",").map((x) => x.trim()).filter(Boolean);

/**
 * Step 2 — audience (spec §7): filters AND together, values in one filter OR;
 * manual additions/removals; live count with consent and cap skips and five
 * sample names; save as a segment. Changes autosave.
 */
export function AudienceEditor({
  campaignId,
  initial,
  initialPreview,
  locked,
  options,
}: {
  campaignId: string;
  initial: AudienceFilter;
  initialPreview: CampaignPreview;
  locked: boolean;
  options: { categories: Option[]; actions: Option[]; events: Option[]; segments: { id: string; name: string; filter: AudienceFilter }[]; makes: string[]; names: Record<string, string> };
}) {
  const t = useTranslations("campaigns");
  const [f, setF] = useState<AudienceFilter>(initial);
  const [preview, setPreview] = useState(initialPreview);
  const [saved, setSaved] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const [names, setNames] = useState<Record<string, string>>(options.names);
  const [query, setQuery] = useState("");
  const [found, setFound] = useState<{ id: string; name: string; sub: string }[]>([]);
  const [segmentName, setSegmentName] = useState("");
  // Last filter counted, so a re-run effect (Strict Mode, unrelated renders) doesn't save or count again.
  const lastSaved = useRef(JSON.stringify(initial));

  useEffect(() => {
    const snapshot = JSON.stringify(f);
    if (snapshot === lastSaved.current) return;
    const id = window.setTimeout(() => {
      start(async () => {
        if (!locked) await saveDraftAction(campaignId, { filter: f });
        lastSaved.current = snapshot;
        setPreview(await audienceCountAction(campaignId, f));
      });
    }, 500);
    return () => window.clearTimeout(id);
  }, [f, campaignId, locked]);

  useEffect(() => {
    if (query.trim().length < 2) return;
    const id = window.setTimeout(async () => setFound(await customerSearchAction(query)), 300);
    return () => window.clearTimeout(id);
  }, [query]);

  const set = (patch: Partial<AudienceFilter>) => setF((prev) => ({ ...prev, ...patch }));
  const toggle = (arr: string[] | undefined, v: string, on: boolean) => (on ? [...new Set([...(arr ?? []), v])] : (arr ?? []).filter((x) => x !== v));

  return (
    <div className="space-y-6">
      <Card className="sticky top-2 z-10 border-red/50">
        <p className="display text-3xl" aria-live="polite">{t("countMatched", { n: preview.matched })}</p>
        <p className="mt-1 text-[15px]">
          {t("countLine", { sms: preview.perChannel.sms, email: preview.perChannel.email, push: preview.perChannel.push })}
          {" · "}
          {t("countSkipped", { n: Object.values(preview.skipped).reduce((a, b) => a + b, 0) })}
        </p>
        {Object.keys(preview.skipped).length > 0 && (
          <p className="text-[13px] text-muted">{Object.entries(preview.skipped).map(([k, n]) => `${t(`skip.${k}`)}: ${n}`).join(" · ")}</p>
        )}
        {preview.sample.length > 0 && <p className="mt-1 text-[13px] text-muted">{preview.sample.join(", ")}{preview.recipients > preview.sample.length ? "…" : ""}</p>}
        {preview.estimatedCostGrosze != null && <p className="mt-1 text-[13px] text-muted">{t("estimatedCost", { amount: formatMoney(preview.estimatedCostGrosze) })}</p>}
        {pending && <p className="text-[13px] text-muted">{t("counting")}</p>}
      </Card>

      {locked && <Notice tone="info">{t("lockedNote")}</Notice>}
      <fieldset disabled={locked} className="space-y-6">
        {options.segments.length > 0 && (
          <Select id="segment" label={t("segment")} value="" onChange={(e) => { const s = options.segments.find((x) => x.id === e.target.value); if (s) setF(s.filter); }}>
            <option value="">{t("segmentPick")}</option>
            {options.segments.map((s) => (
              <option key={s.id} value={s.id}>{s.name}</option>
            ))}
          </Select>
        )}

        <Card>
          <Eyebrow className="mb-3">{t("fCustomer")}</Eyebrow>
          <div className="grid gap-4 sm:grid-cols-2">
            <Select id="vip" label={t("fVip")} value={f.vip ?? "all"} onChange={(e) => set({ vip: e.target.value as AudienceFilter["vip"] })}>
              <option value="all">{t("vipAll")}</option>
              <option value="only">{t("vipOnly")}</option>
              <option value="exclude">{t("vipExclude")}</option>
            </Select>
            <Select id="account" label={t("fAccount")} value={f.account ?? "all"} onChange={(e) => set({ account: e.target.value as AudienceFilter["account"] })}>
              <option value="all">{t("accountAll")}</option>
              <option value="activated">{t("accountActivated")}</option>
              <option value="not_activated">{t("accountNot")}</option>
            </Select>
          </div>
          <div className="mt-2 flex flex-wrap gap-x-6">
            {(["private", "company"] as const).map((v) => (
              <Checkbox key={v} id={`type-${v}`} label={t(`type_${v}`)} checked={f.customerTypes?.includes(v) ?? false} onChange={(e) => set({ customerTypes: toggle(f.customerTypes, v, e.target.checked) as ("private" | "company")[] })} />
            ))}
          </div>
        </Card>

        <Card>
          <Eyebrow className="mb-3">{t("fVehicle")}</Eyebrow>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field id="makes" label={t("fMakes")} hint={t("commaHint")} list="campaign-makes" defaultValue={(f.vehicle?.makes ?? []).join(", ")} onBlur={(e) => set({ vehicle: { ...f.vehicle, makes: list(e.target.value) } })} />
            <datalist id="campaign-makes">{options.makes.map((m) => <option key={m} value={m} />)}</datalist>
            <Field id="models" label={t("fModels")} hint={t("commaHint")} defaultValue={(f.vehicle?.models ?? []).join(", ")} onBlur={(e) => set({ vehicle: { ...f.vehicle, models: list(e.target.value) } })} />
            <Field id="yearFrom" label={t("fYearFrom")} inputMode="numeric" defaultValue={f.vehicle?.yearFrom?.toString() ?? ""} onBlur={(e) => set({ vehicle: { ...f.vehicle, yearFrom: Number(e.target.value) || null } })} />
            <Field id="yearTo" label={t("fYearTo")} inputMode="numeric" defaultValue={f.vehicle?.yearTo?.toString() ?? ""} onBlur={(e) => set({ vehicle: { ...f.vehicle, yearTo: Number(e.target.value) || null } })} />
            <Field id="fuels" label={t("fFuels")} hint={t("commaHint")} defaultValue={(f.vehicle?.fuels ?? []).join(", ")} onBlur={(e) => set({ vehicle: { ...f.vehicle, fuels: list(e.target.value) } })} />
          </div>
          <div className="mt-2 flex flex-wrap gap-x-6">
            {(["eu", "usa", "other"] as const).map((o) => (
              <Checkbox key={o} id={`origin-${o}`} label={t(`origin_${o}`)} checked={f.vehicle?.origins?.includes(o) ?? false} onChange={(e) => set({ vehicle: { ...f.vehicle, origins: toggle(f.vehicle?.origins, o, e.target.checked) as ("eu" | "usa" | "other")[] } })} />
            ))}
          </div>
        </Card>

        <Card>
          <Eyebrow className="mb-3">{t("fHistory")}</Eyebrow>
          <div className="grid gap-4 sm:grid-cols-2">
            <Select id="historyMode" label={t("fHistoryMode")} value={f.history?.mode ?? ""} onChange={(e) => set({ history: e.target.value ? { ...(f.history ?? {}), mode: e.target.value as "has" | "never" } : null })}>
              <option value="">{t("any")}</option>
              <option value="has">{t("historyHas")}</option>
              <option value="never">{t("historyNever")}</option>
            </Select>
            <Field id="historyMonths" label={t("fWithinMonths")} inputMode="numeric" defaultValue={f.history?.withinMonths?.toString() ?? ""} onBlur={(e) => f.history && set({ history: { ...f.history, withinMonths: Number(e.target.value) || null } })} />
          </div>
          {f.history && (
            <div className="mt-3 grid gap-x-6 sm:grid-cols-2">
              {options.categories.map((c) => (
                <Checkbox key={c.id} id={`cat-${c.id}`} label={c.name} checked={f.history?.categoryIds?.includes(c.id) ?? false} onChange={(e) => set({ history: { ...f.history!, categoryIds: toggle(f.history?.categoryIds, c.id, e.target.checked) } })} />
              ))}
              {options.actions.map((a) => (
                <Checkbox key={a.id} id={`act-${a.id}`} label={a.name} checked={f.history?.actionIds?.includes(a.id) ?? false} onChange={(e) => set({ history: { ...f.history!, actionIds: toggle(f.history?.actionIds, a.id, e.target.checked) } })} />
              ))}
            </div>
          )}
        </Card>

        <Card>
          <Eyebrow className="mb-3">{t("fLastVisit")}</Eyebrow>
          <div className="grid gap-4 sm:grid-cols-2">
            <Select id="lastVisit" label={t("fLastVisitMode")} value={f.lastVisit?.mode ?? ""} onChange={(e) => set({ lastVisit: e.target.value ? { mode: e.target.value as "older_than" | "within", months: f.lastVisit?.months ?? 12 } : null })}>
              <option value="">{t("any")}</option>
              <option value="older_than">{t("lastOlder")}</option>
              <option value="within">{t("lastWithin")}</option>
            </Select>
            {f.lastVisit && <Field id="lastMonths" label={t("months")} inputMode="numeric" defaultValue={String(f.lastVisit.months)} onBlur={(e) => set({ lastVisit: { ...f.lastVisit!, months: Number(e.target.value) || 12 } })} />}
          </div>
          <div className="mt-4 grid gap-4 sm:grid-cols-2">
            <Field id="dueDays" label={t("fDueSoon")} hint={t("fDueSoonHint")} inputMode="numeric" defaultValue={f.dueSoon?.withinDays?.toString() ?? ""} onBlur={(e) => set({ dueSoon: e.target.value ? { ...(f.dueSoon ?? {}), withinDays: Number(e.target.value) } : null })} />
            {f.dueSoon && (
              <Select id="dueAction" label={t("fDueAction")} value={f.dueSoon.actionIds?.[0] ?? ""} onChange={(e) => set({ dueSoon: { ...f.dueSoon!, actionIds: e.target.value ? [e.target.value] : [] } })}>
                <option value="">{t("any")}</option>
                {options.actions.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
              </Select>
            )}
          </div>
          {options.events.length > 0 && (
            <div className="mt-4 grid gap-4 sm:grid-cols-2">
              <Select id="event" label={t("fEvent")} value={f.event?.eventId ?? ""} onChange={(e) => set({ event: e.target.value ? { eventId: e.target.value, mode: f.event?.mode ?? "rsvp" } : null })}>
                <option value="">{t("any")}</option>
                {options.events.map((ev) => <option key={ev.id} value={ev.id}>{ev.name}</option>)}
              </Select>
              {f.event && (
                <Select id="eventMode" label={t("fEventMode")} value={f.event.mode} onChange={(e) => set({ event: { ...f.event!, mode: e.target.value as "rsvp" | "attended" } })}>
                  <option value="rsvp">{t("eventRsvp")}</option>
                  <option value="attended">{t("eventAttended")}</option>
                </Select>
              )}
            </div>
          )}
        </Card>

        <Card>
          <Eyebrow className="mb-3">{t("fManual")}</Eyebrow>
          <Field id="manual" label={t("fManualSearch")} value={query} onChange={(e) => setQuery(e.target.value)} autoComplete="off" />
          {found.length > 0 && query.trim().length >= 2 && (
            <ul className="mt-2 divide-y divide-line border-y border-line">
              {found.map((c) => (
                <li key={c.id} className="flex items-center justify-between gap-2 py-2">
                  <span>{c.name} <span className="text-[13px] text-muted">{c.sub}</span></span>
                  <span className="flex gap-2">
                    <Button type="button" variant="secondary" onClick={() => { setNames((n) => ({ ...n, [c.id]: c.name })); set({ include: toggle(f.include, c.id, true), exclude: toggle(f.exclude, c.id, false) }); }}>{t("add")}</Button>
                    <Button type="button" variant="ghost" onClick={() => { setNames((n) => ({ ...n, [c.id]: c.name })); set({ exclude: toggle(f.exclude, c.id, true), include: toggle(f.include, c.id, false) }); }}>{t("remove")}</Button>
                  </span>
                </li>
              ))}
            </ul>
          )}
          {(f.include?.length || f.exclude?.length) ? (
            <div className="mt-3 space-y-1 text-[15px]">
              {f.include?.map((id) => <p key={id}>+ {names[id] ?? id} <button type="button" className="ml-2 underline" onClick={() => set({ include: toggle(f.include, id, false) })}>{t("undo")}</button></p>)}
              {f.exclude?.map((id) => <p key={id} className="text-muted">− {names[id] ?? id} <button type="button" className="ml-2 underline" onClick={() => set({ exclude: toggle(f.exclude, id, false) })}>{t("undo")}</button></p>)}
            </div>
          ) : null}
        </Card>

        <Card>
          <Eyebrow className="mb-3">{t("saveSegment")}</Eyebrow>
          <div className="grid grid-cols-[1fr_auto] items-end gap-2">
            <Field id="segmentName" label={t("segmentName")} value={segmentName} onChange={(e) => setSegmentName(e.target.value)} />
            <Button type="button" variant="secondary" onClick={() => start(async () => { const r = await saveSegmentAction(segmentName, f); setSaved(r.message ?? r.error ?? null); if (r.ok) setSegmentName(""); })}>{t("save")}</Button>
          </div>
          {saved && <p className="mt-2 text-[15px] text-muted">{saved}</p>}
        </Card>
      </fieldset>
    </div>
  );
}
