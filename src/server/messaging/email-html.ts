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

function esc(s: string) {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

const BUTTON_LINE = /^(.{2,60}?):\s*(https?:\/\/\S+)$/;

export function renderEmailHtml(input: {
  subject: string;
  text: string;
  footerLines: string[];
}): string {
  const base = env().APP_URL.replace(/\/$/, "");
  const logo = `${base}/brand/logo/png/jkn-logo-pelne-biale-1600px.png`;
  const blocks = input.text
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => {
      const m = p.match(BUTTON_LINE);
      if (m) {
        return `<tr><td style="padding:8px 0 20px"><a href="${esc(m[2])}" style="display:inline-block;background:${RED};color:#ffffff;text-decoration:none;font-weight:700;font-size:16px;line-height:48px;padding:0 28px;border-radius:999px">${esc(m[1])}</a></td></tr>`;
      }
      return `<tr><td style="padding:0 0 16px;font-size:16px;line-height:1.6;color:${INK}">${esc(p).replace(/\n/g, "<br>")}</td></tr>`;
    })
    .join("");
  const footer = input.footerLines.map((l) => esc(l)).join("<br>");
  return `<!doctype html><html lang="pl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(input.subject)}</title></head>
<body style="margin:0;padding:0;background:#F3F3F1;font-family:Archivo,'Helvetica Neue',Arial,sans-serif">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#F3F3F1"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border-radius:10px;overflow:hidden;border:1px solid ${LINE}">
<tr><td style="background:#0A0A0B;padding:28px 32px"><img src="${logo}" width="180" alt="JKN Motors" style="display:block;width:180px;height:auto;border:0"></td></tr>
<tr><td style="height:3px;background:${RED};font-size:0;line-height:0">&nbsp;</td></tr>
<tr><td style="padding:32px 32px 12px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0">${blocks}</table></td></tr>
<tr><td style="padding:16px 32px 28px;border-top:1px solid ${LINE};font-size:12px;line-height:1.6;color:${MUTED}">${footer}</td></tr>
</table></td></tr></table></body></html>`;
}
