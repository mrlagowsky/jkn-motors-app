import { env } from "../env";

/**
 * Branded email frame (build spec §13): dark header with the white logo, light
 * body (renders reliably across email apps), red button, Archivo with system
 * fallbacks. Built from the plain-text body so both versions always match:
 * a paragraph of the form "Label: https://…" becomes a button.
 */
const RED = "#C8102E";
const INK = "#111111";
const MUTED = "#555555";
const LINE = "#D9D9DC";

export function esc(s: string) {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

const BUTTON_LINE = /^(.{2,60}?):\s*(https?:\/\/\S+)$/;

/** Building blocks of the branded frame, shared with campaign e-mails. */
export const emailParts = {
  button: (label: string, url: string) =>
    `<tr><td style="padding:8px 0 20px"><a href="${esc(url)}" style="display:inline-block;background:${RED};color:#ffffff;text-decoration:none;font-weight:700;font-size:16px;line-height:48px;padding:0 28px;border-radius:999px">${esc(label)}</a></td></tr>`,
  paragraph: (text: string) => `<tr><td style="padding:0 0 16px;font-size:16px;line-height:1.6;color:${INK}">${esc(text).replace(/\n/g, "<br>")}</td></tr>`,
  heading: (text: string) =>
    `<tr><td style="padding:4px 0 12px;font-size:24px;line-height:1.2;font-weight:800;letter-spacing:-0.01em;color:${INK}">${esc(text)}</td></tr>`,
  image: (url: string, alt: string) =>
    `<tr><td style="padding:4px 0 20px"><img src="${esc(url)}" alt="${esc(alt)}" width="496" style="display:block;width:100%;max-width:496px;height:auto;border:0;border-radius:8px"></td></tr>`,
  /** Speed-lines divider (brand). */
  divider: () =>
    `<tr><td style="padding:8px 0 24px"><span style="display:inline-block;width:24px;height:3px;background:${RED}"></span>&nbsp;<span style="display:inline-block;width:16px;height:3px;background:${RED}"></span>&nbsp;<span style="display:inline-block;width:8px;height:3px;background:${RED}"></span></td></tr>`,
};

export function emailFrame(input: { subject: string; preheader?: string | null; rows: string; footerHtml: string; trailer?: string }): string {
  const base = env().APP_URL.replace(/\/$/, "");
  const logo = `${base}/brand/logo/png/jkn-logo-pelne-biale-1600px.png`;
  const preheader = input.preheader
    ? `<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent">${esc(input.preheader)}</div>`
    : "";
  return `<!doctype html><html lang="pl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(input.subject)}</title></head>
<body style="margin:0;padding:0;background:#F3F3F1;font-family:Archivo,'Helvetica Neue',Arial,sans-serif">${preheader}
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#F3F3F1"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border-radius:10px;overflow:hidden;border:1px solid ${LINE}">
<tr><td style="background:#0A0A0B;padding:28px 32px"><img src="${logo}" width="180" alt="JKN Motors" style="display:block;width:180px;height:auto;border:0"></td></tr>
<tr><td style="height:3px;background:${RED};font-size:0;line-height:0">&nbsp;</td></tr>
<tr><td style="padding:32px 32px 12px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0">${input.rows}</table></td></tr>
<tr><td style="padding:16px 32px 28px;border-top:1px solid ${LINE};font-size:12px;line-height:1.6;color:${MUTED}">${input.footerHtml}</td></tr>
</table></td></tr></table>${input.trailer ?? ""}</body></html>`;
}

export function renderEmailHtml(input: {
  subject: string;
  text: string;
  footerLines: string[];
}): string {
  const rows = input.text
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => {
      const m = p.match(BUTTON_LINE);
      return m ? emailParts.button(m[1], m[2]) : emailParts.paragraph(p);
    })
    .join("");
  return emailFrame({ subject: input.subject, rows, footerHtml: input.footerLines.map((l) => esc(l)).join("<br>") });
}
