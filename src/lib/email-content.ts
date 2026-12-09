/** Email-client-safe presentation. Pure and client-safe: no transport, DB or React. */
import { HAULSPAN_IDENTITY } from "@/brand/identity";
import { HAULSPAN_BRAND_TOKENS } from "@/theme/generated/brand-tokens";

export type EmailBlock =
  | { kind: "paragraph" | "note"; text: string }
  | { kind: "details"; rows: readonly { label: string; value: string }[] }
  | { kind: "list"; items: readonly string[] }
  | { kind: "action"; label: string; url: string };

export interface EmailContent {
  subject: string;
  body: string;
  html: string;
}

interface EmailPresentation {
  subject: string;
  title?: string;
  preview?: string;
  blocks: readonly EmailBlock[];
}

const light = HAULSPAN_BRAND_TOKENS.light.foundation.color;
const dark = HAULSPAN_BRAND_TOKENS.dark.foundation.color;

function escape(value: string): string {
  return value.replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[character]!);
}

function lines(value: string): string {
  return escape(value).replace(/\r?\n/g, "<br>");
}

/** Only explicit web actions become links; arbitrary body text never becomes HTML. */
function actionUrl(raw: string): string {
  const url = new URL(raw);
  const local = url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if ((url.protocol !== "https:" && !local) || url.username || url.password) {
    throw new Error("Email action requires an HTTPS URL");
  }
  return escape(url.href);
}

function blockText(block: EmailBlock): string {
  switch (block.kind) {
    case "paragraph":
    case "note": return block.text;
    case "details": return block.rows.map(({ label, value }) => `${label}: ${value}`).join("\n");
    case "list": return block.items.map((item) => `• ${item}`).join("\n");
    case "action": return `${block.label}:\n${block.url}`;
  }
}

function blockHtml(block: EmailBlock): string {
  switch (block.kind) {
    case "paragraph":
      return `<p style="margin:0 0 20px;font-size:16px;line-height:26px;overflow-wrap:anywhere;word-break:break-word">${lines(block.text)}</p>`;
    case "note":
      return `<p class="muted" style="margin:0 0 20px;color:${light.inkMuted};font-size:14px;line-height:22px;overflow-wrap:anywhere;word-break:break-word">${lines(block.text)}</p>`;
    case "details":
      return `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" class="details" bgcolor="${light.sunken}" style="width:100%;table-layout:fixed;margin:0 0 24px;background:${light.sunken};border-radius:8px"><tr><td style="padding:18px 20px">${block.rows.map(({ label, value }) => `<p style="margin:0 0 12px;font-size:16px;line-height:24px;overflow-wrap:anywhere;word-break:break-word"><span class="muted" style="color:${light.inkMuted};font-size:13px">${escape(label)}</span><br><strong style="font-weight:600">${lines(value)}</strong></p>`).join("")}</td></tr></table>`;
    case "list":
      return `<ul style="margin:0 0 24px;padding-left:22px;font-size:16px;line-height:26px">${block.items.map((item) => `<li style="padding:0 0 10px;overflow-wrap:anywhere;word-break:break-word">${lines(item)}</li>`).join("")}</ul>`;
    case "action": {
      const href = actionUrl(block.url);
      return `<table role="presentation" cellspacing="0" cellpadding="0" border="0" style="margin:4px 0 24px"><tr><td class="action" align="center" bgcolor="${light.actionBlue}" style="background:${light.actionBlue};border-radius:6px;mso-padding-alt:14px 24px"><a class="action" href="${href}" style="display:inline-block;background:${light.actionBlue};border:1px solid ${light.actionBlue};border-radius:6px;color:${light.white};font-size:16px;font-weight:600;line-height:24px;padding:14px 24px;text-align:center;text-decoration:none;mso-padding-alt:0">${escape(block.label)}</a></td></tr></table><p class="muted" style="margin:0 0 24px;color:${light.inkMuted};font-size:13px;line-height:21px">If the button doesn’t open, copy this address into your browser:<br><a class="text-link" href="${href}" style="color:${light.actionBlue};text-decoration:underline;overflow-wrap:anywhere;word-break:break-all">${escape(block.url)}</a></p>`;
    }
  }
}

/** HTML and text share the same blocks, including the account, amounts and action. */
export function buildEmailContent(input: EmailPresentation): EmailContent {
  const body = input.blocks.map(blockText).join("\n\n");
  const title = input.title ?? input.subject;
  const preview = input.preview ?? body.replace(/\s+/g, " ").slice(0, 140);
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark"><meta name="supported-color-schemes" content="light dark"><title>${escape(input.subject)}</title>
<style>
body,table,td,a{-webkit-text-size-adjust:100%;-ms-text-size-adjust:100%}table{border-collapse:collapse;mso-table-lspace:0;mso-table-rspace:0}
@media screen and (max-width:600px){.content{padding:28px 22px!important}.email-title{font-size:26px!important;line-height:32px!important}}
@media(prefers-color-scheme:dark){.canvas{background:${dark.carbon}!important}.paper{background:${dark.carbonRaised}!important;color:${dark.darkText}!important}.details{background:${dark.carbonControl}!important}.muted{color:${dark.darkTextMuted}!important}.action{background:${dark.darkActionBlue}!important;border-color:${dark.darkActionBlue}!important;color:${dark.carbon}!important}.text-link{color:${dark.darkActionBlue}!important}}
</style></head>
<body class="canvas" style="margin:0;padding:0;width:100%;background:${light.canvas};font-family:Arial,Helvetica,sans-serif;color:${light.ink}">
<div style="display:none;font-size:1px;line-height:1px;max-height:0;max-width:0;opacity:0;overflow:hidden;mso-hide:all">${escape(preview)}</div>
<table role="presentation" class="canvas" width="100%" cellspacing="0" cellpadding="0" border="0" bgcolor="${light.canvas}" style="width:100%;background:${light.canvas}"><tr><td align="center" style="padding:32px 12px">
<!--[if mso]><table role="presentation" width="600" align="center"><tr><td><![endif]-->
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="width:100%;max-width:600px;table-layout:fixed">
<tr><td bgcolor="${light.midnight}" style="padding:24px 32px;background:${light.midnight};color:${light.white};border-radius:12px 12px 0 0"><p style="margin:0;color:${light.white};font-size:22px;font-weight:700;letter-spacing:-0.8px;line-height:32px">${escape(HAULSPAN_IDENTITY.webProductName)}</p></td></tr>
<tr><td class="paper content" bgcolor="${light.white}" style="padding:36px 32px 16px;background:${light.white};color:${light.ink};border-radius:0 0 12px 12px;overflow-wrap:anywhere;word-break:break-word"><h1 class="email-title" style="margin:0 0 24px;font-size:30px;line-height:38px;font-weight:700;letter-spacing:-0.7px">${escape(title)}</h1>${input.blocks.map(blockHtml).join("\n")}</td></tr>
<tr><td align="center" style="padding:24px 20px"><p class="muted" style="margin:0;color:${light.inkMuted};font-size:13px;line-height:21px">${escape(HAULSPAN_IDENTITY.webProductName)} &middot; ${escape(HAULSPAN_IDENTITY.endorsement)}<br>${escape(HAULSPAN_IDENTITY.tagline)}</p></td></tr>
</table><!--[if mso]></td></tr></table><![endif]-->
</td></tr></table></body></html>`;
  return { subject: input.subject, body, html };
}

/** Existing text-only callers receive the same layout without changing their text. */
export function plainEmailHtml(subject: string, body: string): string {
  return buildEmailContent({
    subject,
    blocks: body.split(/\r?\n\s*\r?\n/).map((text) => ({ kind: "paragraph", text })),
  }).html;
}
