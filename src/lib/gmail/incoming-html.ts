/**
 * Strict projection for untrusted incoming Gmail HTML.
 *
 * This module is server-only. The browser may render its output because every
 * network-loading or active-content surface is removed here first.
 */
import "server-only";
import sanitizeHtml from "sanitize-html";

const ALLOWED_INCOMING_TAGS = [
  "p",
  "div",
  "span",
  "br",
  "hr",
  "strong",
  "b",
  "em",
  "i",
  "u",
  "s",
  "strike",
  "del",
  "ul",
  "ol",
  "li",
  "blockquote",
  "pre",
  "code",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "table",
  "caption",
  "thead",
  "tbody",
  "tfoot",
  "tr",
  "th",
  "td",
  "a",
] as const;

const NON_TEXT_TAGS = [
  "script",
  "style",
  "textarea",
  "option",
  "form",
  "button",
  "select",
  "input",
  "iframe",
  "object",
  "embed",
  "svg",
  "math",
] as const;

function safeLink(value: string | undefined): string | null {
  const href = value?.trim();
  if (!href || !/^(?:https?:\/\/|mailto:|tel:)/i.test(href)) return null;
  return href;
}

function safeTableSpan(value: string | undefined): string | null {
  if (!value || !/^\d{1,2}$/.test(value)) return null;
  const span = Number.parseInt(value, 10);
  return span >= 1 && span <= 20 ? String(span) : null;
}

/**
 * Keep readable operational layout while removing active content, tracking
 * pixels, CSS, forms, and URLs that can execute or target the TMS origin.
 */
export function sanitizeIncomingGmailHtml(
  value: string,
  maxChars = 100_000
): string {
  if (maxChars <= 0) return "";
  return sanitizeHtml(value.slice(0, maxChars), {
    allowedTags: [...ALLOWED_INCOMING_TAGS],
    allowedAttributes: {
      a: ["href", "title", "target", "rel"],
      th: ["colspan", "rowspan"],
      td: ["colspan", "rowspan"],
    },
    allowedSchemes: ["http", "https", "mailto", "tel"],
    allowProtocolRelative: false,
    disallowedTagsMode: "discard",
    enforceHtmlBoundary: true,
    nonTextTags: [...NON_TEXT_TAGS],
    transformTags: {
      a: (_tagName, attributes) => {
        const href = safeLink(attributes.href);
        return {
          tagName: "a",
          attribs: href
            ? {
                href,
                ...(attributes.title
                  ? { title: attributes.title.slice(0, 500) }
                  : {}),
                target: "_blank",
                rel: "noopener noreferrer nofollow",
              }
            : {},
        };
      },
      th: (_tagName, attributes) => {
        const colspan = safeTableSpan(attributes.colspan);
        const rowspan = safeTableSpan(attributes.rowspan);
        return {
          tagName: "th",
          attribs: {
            ...(colspan ? { colspan } : {}),
            ...(rowspan ? { rowspan } : {}),
          },
        };
      },
      td: (_tagName, attributes) => {
        const colspan = safeTableSpan(attributes.colspan);
        const rowspan = safeTableSpan(attributes.rowspan);
        return {
          tagName: "td",
          attribs: {
            ...(colspan ? { colspan } : {}),
            ...(rowspan ? { rowspan } : {}),
          },
        };
      },
    },
  }).trim();
}

/** Derive the inert text alternative used by AI, search, and text fallback. */
export function incomingGmailHtmlToText(
  sanitizedHtml: string,
  maxChars = 100_000
): string {
  if (maxChars <= 0) return "";
  const withLayoutBreaks = sanitizedHtml
    .replace(/<\s*br\s*\/?>/gi, "\n")
    .replace(/<\s*hr\s*\/?>/gi, "\n\n")
    .replace(/<\s*\/\s*(?:p|div|li|blockquote|pre|h[1-6]|tr|caption)\s*>/gi, "\n")
    .replace(/<\s*\/\s*(?:th|td)\s*>/gi, "\t")
    .replace(/<\s*li\b[^>]*>/gi, "• ");
  return sanitizeHtml(withLayoutBreaks, {
    allowedTags: [],
    allowedAttributes: {},
  })
    // sanitize-html escapes these three text characters on serialization.
    // Tags are already gone, so decoding them here cannot create markup.
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .replace(/\u00a0/g, " ")
    .replace(/\r/g, "")
    .replace(/\n[ \t]+/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\t{2,}/g, "\t")
    .replace(/\n{2,}/g, "\n")
    .trim()
    .slice(0, maxChars);
}
