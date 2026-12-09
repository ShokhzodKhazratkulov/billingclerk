/**
 * Native Share for a finalized settlement statement (Web Share API, level 2 —
 * "file share"). Lets an owner send a driver's statement PDF straight from the
 * browser's system share sheet to Telegram/WhatsApp/AirDrop/Mail/etc, on
 * Windows (Chrome/Edge), macOS Safari, iOS, and Android.
 *
 * ZERO server imports (C-8: a "use client" component importing a module that
 * transitively pulls in db/with-org/qbo/pg breaks the build with "Can't
 * resolve 'dns'/'fs'"). This module only touches `fetch`/`navigator`, and only
 * inside functions — never at module top (no DOM access at import time, so it
 * stays safe to import during SSR/build).
 */

// ─── 1. Mode decision (pure) ─────────────────────────────────────────────────

export type ShareMode = "file-share" | "link-share" | "clipboard";

/**
 * Decide which share affordance to offer given the browser's capabilities.
 * Pure — no navigator access here; the caller probes `navigator` at click time
 * (feature-detect at CLICK time, not render) and passes the booleans in.
 *
 * Priority: a real file share (drops the PDF straight into Telegram/WhatsApp/
 * etc — the actual point of this feature) beats a bare `navigator.share` URL
 * share (the statement URL is auth-walled, so a plain link share is a dead
 * end for the recipient) beats a manual copy-link/download fallback.
 */
export function pickShareMode(caps: {
  canShareFiles: boolean;
  canShare: boolean;
  hasClipboard: boolean;
}): ShareMode {
  if (caps.canShareFiles) return "file-share";
  if (caps.canShare) return "link-share";
  return "clipboard";
}

// ─── 2. Share copy + filename (pure) ─────────────────────────────────────────

export interface StatementShareMeta {
  driverName: string;
  periodLabel: string;
  statementNumber?: number | null;
}

export interface StatementShareData {
  title: string;
  text: string;
  filename: string;
}

/** Strip everything except alnum/dot/dash/underscore — safe for a filename or
 *  a Content-Disposition-style token, mirrors the API route's own sanitizer. */
function sanitizeToken(raw: string): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9._-]/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "");
  return cleaned || "statement";
}

/**
 * Build the share sheet's title/text and a sanitized filename for a statement.
 * Pure — no I/O. `statementNumber` (when present) wins over the period label
 * for the filename, matching the API route's own `statement-<ref>.pdf` naming
 * so a shared file and a downloaded file never disagree.
 */
export function statementShareData(meta: StatementShareMeta): StatementShareData {
  const ref = meta.statementNumber != null ? String(meta.statementNumber) : meta.periodLabel;
  return {
    title: `Settlement statement — ${meta.driverName}`,
    text: `Settlement statement for ${meta.driverName}, ${meta.periodLabel}.`,
    filename: `statement-${sanitizeToken(ref)}.pdf`,
  };
}

// ─── 3. Orchestrator ─────────────────────────────────────────────────────────

export type ShareResult =
  | { outcome: "shared" }
  | { outcome: "cancelled" }
  | { outcome: "unsupported" }
  | { outcome: "error"; message: string };

export interface ShareStatementInput {
  /** The statement artifact URL, e.g. /api/settlements/statement?id=…&download=1 */
  fetchUrl: string;
  /** The on-screen page URL to offer as a link-share/clipboard fallback. */
  pageUrl: string;
  meta: StatementShareMeta;
}

/**
 * Fetch the statement PDF from the existing download route (same-origin,
 * credentials included) and hand it to the OS share sheet. Falls back to a
 * URL share, then signals "unsupported" so the caller can offer Copy link /
 * Download instead. Never throws — the caller UI branches on `outcome`.
 */
export async function shareStatement(input: ShareStatementInput): Promise<ShareResult> {
  const nav = typeof navigator === "undefined" ? undefined : navigator;
  const { title, text, filename } = statementShareData(input.meta);

  try {
    const canShare = typeof nav?.share === "function";
    // navigator.canShare is itself optional (older Chromium); guard both.
    const canShareFilesProbe = typeof nav?.canShare === "function";

    let file: File | null = null;
    if (canShareFilesProbe) {
      const res = await fetch(input.fetchUrl, { credentials: "include" });
      if (!res.ok) {
        return { outcome: "error", message: `Failed to fetch statement (${res.status})` };
      }
      const blob = await res.blob();
      file = new File([blob], filename, { type: "application/pdf" });
    }

    const canShareFiles = !!file && !!nav?.canShare?.({ files: [file] });
    const mode = pickShareMode({ canShareFiles, canShare, hasClipboard: typeof nav?.clipboard?.writeText === "function" });

    if (mode === "file-share" && file) {
      await nav!.share!({ files: [file], title, text });
      return { outcome: "shared" };
    }
    if (mode === "link-share" && canShare) {
      // File share unsupported here — prefer it when possible, but the URL is
      // auth-walled, so this is a degraded fallback, not the primary path.
      await nav!.share!({ title, text, url: input.pageUrl });
      return { outcome: "shared" };
    }
    return { outcome: "unsupported" };
  } catch (error) {
    // The user closing the native share sheet throws a DOMException named
    // AbortError — that's a cancel, not a failure, and must never toast.
    if (error instanceof Error && error.name === "AbortError") {
      return { outcome: "cancelled" };
    }
    return {
      outcome: "error",
      message: error instanceof Error ? error.message : "Share failed.",
    };
  }
}
