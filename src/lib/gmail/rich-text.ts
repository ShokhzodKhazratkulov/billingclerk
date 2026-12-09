/**
 * Restricted outgoing email rich text.
 *
 * Incoming Gmail HTML remains plain text in the TMS. This module only accepts
 * operator-authored compose/signature HTML and strips everything outside the
 * small formatting vocabulary exposed by our editor.
 */
import "server-only";
import sanitizeHtml from "sanitize-html";

const ALLOWED_TAGS = [
  "p",
  "div",
  "br",
  "strong",
  "b",
  "em",
  "i",
  "u",
  "s",
  "strike",
  "ul",
  "ol",
  "li",
  "blockquote",
  "a",
] as const;

export function sanitizeGmailRichHtml(value: string): string {
  return sanitizeHtml(value.slice(0, 200_000), {
    allowedTags: [...ALLOWED_TAGS],
    allowedAttributes: {
      a: ["href"],
      p: ["style"],
      div: ["style"],
    },
    allowedStyles: {
      p: { "text-align": [/^(?:left|center|right)$/] },
      div: { "text-align": [/^(?:left|center|right)$/] },
    },
    allowedSchemes: ["http", "https", "mailto"],
    allowProtocolRelative: false,
    disallowedTagsMode: "discard",
    enforceHtmlBoundary: true,
  })
    .trim()
    .slice(0, 200_000);
}

export function gmailRichHtmlToText(value: string): string {
  const withBreaks = value
    .replace(/<\s*br\s*\/?>/gi, "\n")
    .replace(/<\s*\/\s*(p|div|li|blockquote)\s*>/gi, "\n")
    .replace(/<\s*li\b[^>]*>/gi, "• ");
  return sanitizeHtml(withBreaks, {
    allowedTags: [],
    allowedAttributes: {},
  })
    .replace(/\u00a0/g, " ")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
    .slice(0, 100_000);
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function plainTextToGmailHtml(value: string): string {
  return value
    .replace(/\r\n?/g, "\n")
    .split(/\n{2,}/)
    .map(
      (paragraph) =>
        `<p>${escapeHtml(paragraph).replace(/\n/g, "<br>")}</p>`
    )
    .join("");
}

export function appendGmailSignature(args: {
  bodyText: string;
  bodyHtml?: string;
  signatureText?: string | null;
  signatureHtml?: string | null;
}): { text: string; html: string } {
  const bodyText = args.bodyText.trim();
  const bodyHtml = sanitizeGmailRichHtml(
    args.bodyHtml || plainTextToGmailHtml(bodyText)
  );
  const signatureHtml = args.signatureHtml
    ? sanitizeGmailRichHtml(args.signatureHtml)
    : "";
  const signatureText =
    args.signatureText?.trim() ||
    (signatureHtml ? gmailRichHtmlToText(signatureHtml) : "");
  if (!signatureHtml && !signatureText) {
    return { text: bodyText, html: bodyHtml };
  }
  return {
    text: `${bodyText}\n\n--\n${signatureText}`.trim(),
    html: `${bodyHtml}<div><br></div><div>--</div>${signatureHtml ||
      plainTextToGmailHtml(signatureText)}`,
  };
}
