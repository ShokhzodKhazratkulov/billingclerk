/**
 * PR-6 — spreadsheet attachment → CSV-shaped TEXT (NOT vision). Brokers occasionally send a
 * remittance as an .xlsx/.xls workbook. The deterministic adapters (cox-csv especially) and the
 * verbatim amount guard both operate on TEXT, so the cheapest, most reliable path is to convert
 * the workbook to comma-joined rows (one line per row, sheets concatenated) — a spreadsheet is
 * already tabular, so this yields the exact CSV shape cox-csv recognizes, with REAL text the
 * verbatim guard can ground amounts against. No LLM/vision spend for a spreadsheet.
 *
 * SECURITY (xlsx@0.18.5, the last npm-registry SheetJS): this parses UNTRUSTED attachment bytes.
 * The registry build predates the CDN-only patches for CVE-2023-30533 (prototype pollution during
 * read) and CVE-2024-22363 (ReDoS). Defense-in-depth here: (a) a hard byte cap (MAX_XLSX_BYTES)
 * so a maliciously huge/crafted workbook is refused before parse; (b) read options that disable
 * every non-essential parse path — cellFormula/cellHTML/cellStyles off (no formula/HTML parsing),
 * cellDates on (dates as values, not serials); (c) the output is TEXT fed straight into the same
 * untrusted-data pipeline every other blob flows through (a human gates money). We never eval
 * anything from the workbook. See the PR report for the residual-risk note.
 *
 * TOTAL / never throws: a corrupt/encrypted/non-spreadsheet buffer → "" (caught), which the
 * caller treats as "no text blob" (the attachment then falls to the vision path only if it is a
 * vision MIME — a spreadsheet is not, so it simply yields no blob, exactly like today).
 *
 * PURE-ish: no db/network. `xlsx` is pure JS (no native deps), so this module has NO server-only
 * import — but Gmail message intake is server-only, and we keep this out of any client bundle.
 */
import * as XLSX from "xlsx";

/** SECURITY byte cap: refuse an xlsx attachment larger than this BEFORE parsing (a crafted or
 *  huge workbook is a ReDoS / memory risk with the un-patched registry build). A real remittance
 *  workbook is small; 5 MB is generous. */
export const MAX_XLSX_BYTES = 5 * 1024 * 1024;

/** True when an attachment looks like a spreadsheet by MIME or filename. The common MIME strings
 *  plus the .xlsx/.xls/.xlsm/.xlsb extensions (senders mislabel spreadsheets as octet-stream, so
 *  the filename wins when the MIME is wrong/blank). Pure. */
export function isXlsxAttachment(mime: string | null | undefined, filename: string | null | undefined): boolean {
  const m = (mime ?? "").toLowerCase();
  if (
    m === "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" || // .xlsx
    m === "application/vnd.ms-excel" || // .xls
    m === "application/vnd.ms-excel.sheet.macroenabled.12" || // .xlsm
    m === "application/vnd.ms-excel.sheet.binary.macroenabled.12" // .xlsb
  ) {
    return true;
  }
  const name = (filename ?? "").toLowerCase();
  return name.endsWith(".xlsx") || name.endsWith(".xls") || name.endsWith(".xlsm") || name.endsWith(".xlsb");
}

/**
 * Convert a spreadsheet buffer to CSV-shaped text: every sheet's rows joined with commas, sheets
 * concatenated (a blank line between sheets), so a multi-sheet workbook reads as one document the
 * adapters can scan. Returns "" on any failure or when the workbook has no data. Never throws.
 */
export function xlsxToText(bytes: Buffer): string {
  if (!Buffer.isBuffer(bytes) || bytes.length === 0) return "";
  if (bytes.length > MAX_XLSX_BYTES) return ""; // security byte cap — refuse before parse
  try {
    // Read options hardened against the untrusted-input CVEs in the registry build:
    // - type:"buffer" — parse from the raw bytes we hold (no filesystem).
    // - cellFormula:false / cellHTML:false / cellStyles:false — disable the non-value parse paths
    //   (formula + HTML are where the prototype-pollution/ReDoS surface lives; we want VALUES only).
    // - cellDates:true — surface dates as JS Dates (rendered as ISO-ish text by sheet_to_csv),
    //   never Excel serial numbers that would mis-read as amounts.
    // - raw:false — let SheetJS format values to strings (so "300" stays "300", dates readable).
    const wb = XLSX.read(bytes, {
      type: "buffer",
      cellFormula: false,
      cellHTML: false,
      cellStyles: false,
      cellDates: true,
      raw: false,
    });
    const parts: string[] = [];
    for (const sheetName of wb.SheetNames) {
      const ws = wb.Sheets[sheetName];
      if (!ws) continue;
      // sheet_to_csv joins each row's cells with commas and rows with newlines — exactly the
      // CSV shape cox-csv splits on. FS:"," RS:"\n" are the defaults; blankrows:false trims the
      // trailing empty rows Excel leaves behind so the adapter sees only real data rows.
      const csv = XLSX.utils.sheet_to_csv(ws, { blankrows: false }).trim();
      if (csv.length > 0) parts.push(csv);
    }
    return parts.join("\n\n").trim();
  } catch {
    // Corrupt / encrypted / not-a-spreadsheet / SheetJS internal error → "" (no blob), never throw.
    return "";
  }
}
