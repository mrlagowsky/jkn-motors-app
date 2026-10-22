"use client";

/* eslint-disable @next/next/no-img-element -- signed private media URLs */
import { useTranslations } from "next-intl";
import { useEffect, useRef, useState, useTransition } from "react";
import { Eyebrow } from "@/components/brand/speed-lines";
import { Button } from "@/components/ui/button";
import { Checkbox, Field, Select, TextArea, Toggle } from "@/components/ui/field";
import { Card, Notice } from "@/components/ui/layout";
import { CAMPAIGN_SMS_TRANSLITERATE_DEFAULT, composeCampaignSms, PUSH_BODY_MAX, PUSH_TITLE_MAX, toneIssues } from "@/lib/campaign";
import { formatMoney } from "@/lib/format";
import { smsInfo } from "@/lib/sms";
import type { CampaignContent, CampaignExtras, EmailBlock } from "@/server/db/schema";
import { emailPreviewAction, saveDraftAction } from "../actions";
import { CampaignImageUpload } from "./image-upload";

type Channel = "sms" | "email" | "push";
const BLOCKS: EmailBlock["type"][] = ["heading", "text", "image", "button", "car_photo", "divider"];

function newBlock(type: EmailBlock["type"]): EmailBlock {
  switch (type) {
    case "heading":
    case "text":
      return { type, text: "" };
    case "image":
      return { type, assetId: "", alt: "" };
    case "button":
      return { type, label: "Umów wizytę", action: "book" };
    default:
      return { type } as EmailBlock;
  }
}

/** Step 3 — message (spec §7): channels, delivery mode, SMS / e-mail / push editors, counters, tone check, preview. Autosaves. */
export function MessageEditor({
  campaignId,
  type,
  locked,
  initial,
  images,
  actions,
  linkSample,
  pricePerPartGrosze,
  eventDateSample,
}: {
  campaignId: string;
  type: string;
  eventDateSample: string;
  locked: boolean;
  initial: { channels: Channel[]; deliveryMode: "one_channel" | "all_channels"; content: CampaignContent; extras: CampaignExtras };
  images: { id: string; url: string | null; caption: string | null }[];
  actions: { id: string; name: string }[];
  linkSample: string;
  pricePerPartGrosze: number | null;
}) {
  const t = useTranslations("campaigns");
  const [channels, setChannels] = useState<Channel[]>(initial.channels);
  const [mode, setMode] = useState(initial.deliveryMode);
  const [content, setContent] = useState<CampaignContent>({
    sms: initial.content.sms ?? { text: "" },
    email: initial.content.email ?? { subject: "", preheader: "", blocks: [] },
    push: initial.content.push ?? { title: "", body: "" },
  });
  const [extras, setExtras] = useState<CampaignExtras>(initial.extras);
  const [status, setStatus] = useState<string | null>(null);
  const [html, setHtml] = useState<string | null>(null);
  const [width, setWidth] = useState<375 | 600>(375);
  const [, start] = useTransition();
  // Last saved state, so a re-run effect (Strict Mode, unrelated renders) never re-saves unchanged content.
  const lastSaved = useRef(JSON.stringify([channels, mode, content, extras]));

  useEffect(() => {
    const snapshot = JSON.stringify([channels, mode, content, extras]);
    if (locked || snapshot === lastSaved.current) return;
    const id = window.setTimeout(() => {
      start(async () => {
        const r = await saveDraftAction(campaignId, { channels, deliveryMode: mode, content, extras });
        if (r.ok) lastSaved.current = snapshot;
        setStatus(r.ok ? t("autosaved") : r.error ?? null);
      });
    }, 700);
    return () => window.clearTimeout(id);
  }, [channels, mode, content, extras, campaignId, locked, t]);

  const sms = content.sms!;
  const email = content.email!;
  const push = content.push!;
  const transliterate = sms.transliterate ?? CAMPAIGN_SMS_TRANSLITERATE_DEFAULT;
  const smsBody = composeCampaignSms(sms.text, { imię: "Łukasz", pojazd: "Porsche 911", data_wydarzenia: eventDateSample }, { link: linkSample, optOut: linkSample }, transliterate);
  const info = smsInfo(smsBody);
  const tone = toneIssues(sms.text, email.subject, email.preheader, ...email.blocks.map((b) => ("text" in b ? b.text : null)), push.title, push.body);
  const setEmail = (patch: Partial<NonNullable<CampaignContent["email"]>>) => setContent((c) => ({ ...c, email: { ...c.email!, ...patch } }));
  const setBlock = (i: number, b: EmailBlock) => setEmail({ blocks: email.blocks.map((x, j) => (j === i ? b : x)) });
  const move = (i: number, d: -1 | 1) => {
    const next = [...email.blocks];
    const [b] = next.splice(i, 1);
    next.splice(Math.max(0, Math.min(next.length, i + d)), 0, b);
    setEmail({ blocks: next });
  };

  return (
    <fieldset disabled={locked} className="space-y-6">
      {locked && <Notice tone="info">{t("lockedNote")}</Notice>}
      {tone.length > 0 && <Notice tone="warning">{t("toneWarning", { words: tone.join(", ") })}</Notice>}

      <Card>
        <Eyebrow className="mb-3">{t("channels")}</Eyebrow>
        <div className="flex flex-wrap gap-x-6">
          {(["sms", "email", "push"] as Channel[]).map((c) => (
            <Checkbox key={c} id={`ch-${c}`} label={t(`channel_${c}`)} checked={channels.includes(c)} onChange={(e) => setChannels((prev) => (e.target.checked ? [...new Set([...prev, c])] : prev.filter((x) => x !== c)))} />
          ))}
        </div>
        <Select id="mode" label={t("deliveryMode")} value={mode} onChange={(e) => setMode(e.target.value as typeof mode)} className="mt-3">
          <option value="one_channel">{t("modeOne")}</option>
          <option value="all_channels">{t("modeAll")}</option>
        </Select>
      </Card>

      {(type === "seasonal" || type === "offer") && (
        <Card>
          <Eyebrow className="mb-3">{t(type === "seasonal" ? "extrasSeasonal" : "extrasOffer")}</Eyebrow>
          {type === "seasonal" && (
            <Select id="serviceAction" label={t("serviceAction")} value={extras.serviceActionId ?? ""} onChange={(e) => setExtras({ ...extras, serviceActionId: e.target.value || null })}>
              <option value="">—</option>
              {actions.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
            </Select>
          )}
          {type === "offer" && (
            <div className="grid gap-4 sm:grid-cols-2">
              <Field id="validFrom" type="date" label={t("validFrom")} value={extras.validFrom ?? ""} onChange={(e) => setExtras({ ...extras, validFrom: e.target.value || null })} />
              <Field id="validTo" type="date" label={t("validTo")} value={extras.validTo ?? ""} onChange={(e) => setExtras({ ...extras, validTo: e.target.value || null })} />
              <TextArea id="terms" label={t("terms")} rows={2} value={extras.terms ?? ""} onChange={(e) => setExtras({ ...extras, terms: e.target.value || null })} className="sm:col-span-2" />
            </div>
          )}
        </Card>
      )}

      {channels.includes("sms") && (
        <Card>
          <Eyebrow className="mb-3">SMS</Eyebrow>
          <TextArea id="smsText" label={t("smsText")} hint={t("smsHint")} rows={4} value={sms.text} onChange={(e) => setContent((c) => ({ ...c, sms: { ...c.sms, text: e.target.value } }))} />
          <Toggle
            id="smsTransliterate"
            label={t("smsTransliterate")}
            hint={t("smsTransliterateHint")}
            checked={transliterate}
            onChange={(e) => setContent((c) => ({ ...c, sms: { text: c.sms?.text ?? "", transliterate: e.target.checked } }))}
          />
          <p className="mt-3 whitespace-pre-line break-words rounded-media bg-bg3 p-3 text-[15px]">{smsBody}</p>
          <p className="mt-2 text-[15px] text-muted">
            {t("smsCounter", { units: info.units, parts: info.parts })}
            {pricePerPartGrosze != null ? ` · ${t("perRecipient", { amount: formatMoney(info.parts * pricePerPartGrosze) })}` : ""}
          </p>
        </Card>
      )}

      {channels.includes("email") && (
        <Card>
          <Eyebrow className="mb-3">E-mail</Eyebrow>
          <div className="space-y-4">
            <Field id="subject" label={t("subject")} value={email.subject} onChange={(e) => setEmail({ subject: e.target.value })} />
            <Field id="preheader" label={t("preheader")} hint={t("preheaderHint")} value={email.preheader ?? ""} onChange={(e) => setEmail({ preheader: e.target.value })} />
            <ol className="space-y-3">
              {email.blocks.map((b, i) => (
                <li key={i} className="rounded-card border border-line p-3">
                  <div className="mb-2 flex items-center justify-between gap-2">
                    <span className="label text-muted">{t(`block_${b.type}`)}</span>
                    <span className="flex gap-1">
                      <button type="button" className="min-h-10 min-w-10 rounded-full border border-line" aria-label={t("up")} onClick={() => move(i, -1)}>↑</button>
                      <button type="button" className="min-h-10 min-w-10 rounded-full border border-line" aria-label={t("down")} onClick={() => move(i, 1)}>↓</button>
                      <button type="button" className="min-h-10 rounded-full border border-line px-3" onClick={() => setEmail({ blocks: email.blocks.filter((_, j) => j !== i) })}>{t("remove")}</button>
                    </span>
                  </div>
                  {(b.type === "heading" || b.type === "text") && (
                    <TextArea id={`b-${i}`} label={t(`block_${b.type}`)} rows={b.type === "text" ? 4 : 1} value={b.text} onChange={(e) => setBlock(i, { ...b, text: e.target.value })} />
                  )}
                  {b.type === "button" && (
                    <div className="grid gap-3 sm:grid-cols-2">
                      <Field id={`bl-${i}`} label={t("buttonLabel")} value={b.label} onChange={(e) => setBlock(i, { ...b, label: e.target.value })} />
                      <Select id={`ba-${i}`} label={t("buttonAction")} value={b.action} onChange={(e) => setBlock(i, { ...b, action: e.target.value as "book" })}>
                        {(["book", "rsvp", "call", "link"] as const).map((a) => <option key={a} value={a}>{t(`action_${a}`)}</option>)}
                      </Select>
                      {b.action === "link" && <Field id={`bu-${i}`} label={t("buttonUrl")} placeholder="https://" value={b.url ?? ""} onChange={(e) => setBlock(i, { ...b, url: e.target.value })} className="sm:col-span-2" />}
                    </div>
                  )}
                  {b.type === "image" && (
                    <div className="space-y-2">
                      <p className="text-[15px] text-muted">{t("imageHint")}</p>
                      <div className="grid grid-cols-3 gap-2">
                        {images.map((img) => (
                          <button key={img.id} type="button" onClick={() => setBlock(i, { ...b, assetId: img.id })} className={`overflow-hidden rounded-media border-2 ${b.assetId === img.id ? "border-red" : "border-transparent"}`} aria-pressed={b.assetId === img.id}>
                            {img.url ? <img src={img.url} alt={img.caption ?? ""} className="aspect-square w-full object-cover" /> : <span className="block aspect-square bg-bg3" />}
                          </button>
                        ))}
                      </div>
                      <CampaignImageUpload campaignId={campaignId} />
                      <Field id={`alt-${i}`} label={t("imageAlt")} value={b.alt ?? ""} onChange={(e) => setBlock(i, { ...b, alt: e.target.value })} />
                    </div>
                  )}
                  {b.type === "car_photo" && <p className="text-[15px] text-muted">{t("carPhotoHint")}</p>}
                </li>
              ))}
            </ol>
            <div className="flex flex-wrap gap-2">
              {BLOCKS.map((type) => (
                <button key={type} type="button" className="min-h-10 rounded-full border border-dashed border-line px-3 text-[15px]" onClick={() => setEmail({ blocks: [...email.blocks, newBlock(type)] })}>
                  + {t(`block_${type}`)}
                </button>
              ))}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button type="button" variant="secondary" onClick={() => start(async () => setHtml(await emailPreviewAction(campaignId, content)))}>{t("previewEmail")}</Button>
              {html && (
                <>
                  <Button type="button" variant={width === 375 ? "primary" : "ghost"} onClick={() => setWidth(375)}>{t("phone")}</Button>
                  <Button type="button" variant={width === 600 ? "primary" : "ghost"} onClick={() => setWidth(600)}>{t("desktop")}</Button>
                </>
              )}
            </div>
            {html && (
              <div className="overflow-x-auto">
                <iframe title={t("previewEmail")} srcDoc={html} sandbox="" style={{ width, height: 640 }} className="rounded-card border border-line bg-white" />
              </div>
            )}
          </div>
        </Card>
      )}

      {channels.includes("push") && (
        <Card>
          <Eyebrow className="mb-3">{t("channel_push")}</Eyebrow>
          <Field id="pushTitle" label={t("pushTitle")} hint={`${push.title.length}/${PUSH_TITLE_MAX}`} maxLength={PUSH_TITLE_MAX} value={push.title} onChange={(e) => setContent((c) => ({ ...c, push: { ...c.push!, title: e.target.value } }))} />
          <TextArea id="pushBody" label={t("pushBody")} hint={`${push.body.length}/${PUSH_BODY_MAX}`} maxLength={PUSH_BODY_MAX} rows={2} value={push.body} onChange={(e) => setContent((c) => ({ ...c, push: { ...c.push!, body: e.target.value } }))} className="mt-3" />
        </Card>
      )}
      {status && <p className="text-[13px] text-muted" aria-live="polite">{status}</p>}
    </fieldset>
  );
}
