/**
 * Pure helpers for DataTable CSV export — kept out of the .tsx component so they
 * are unit-testable in the node-only vitest env (no React/JSX to transform).
 */

// CSV formula/DDE injection guard: a value starting with =, +, -, @, or a
// leading tab/carriage-return is interpreted as a FORMULA by Excel/Sheets, not
// text — an attacker-influenceable string (e.g. customerName/origin lifted
// from a Telegram rate-con, "=HYPERLINK(...)") would execute on open. Prefix a
// single leading apostrophe so spreadsheets render it as literal text. This
// runs BEFORE the RFC-4180 quoting below so the prefixed value still gets
// quoted/escaped normally if it also needs it (e.g. contains a comma).
const FORMULA_LEAD = /^[=+\-@\t\r]/;
function neutralizeFormula(value: string): string {
  return FORMULA_LEAD.test(value) ? `'${value}` : value;
}

// CSV field escaping: quote any field containing a comma, quote, or newline;
// double up internal quotes per RFC 4180.
export function csvEscape(value: string): string {
  const safe = neutralizeFormula(value);
  if (/[",\n]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

/** ONE spelling of the degraded-money notice row, so every CSV that can carry
 *  server notices labels them identically (Trip report + custom report). */
export const MONEY_NOTICE_CSV_LABEL = "Money notice";

export function moneyNoticeCsvRows(notices: readonly string[]): string[] {
  return notices.map((notice) => `${MONEY_NOTICE_CSV_LABEL},${csvEscape(notice)}`);
}

/**
 * Prefix a CSV with its money notices. A blank money cell in an export is
 * honest only if the reason travels with it — otherwise the recipient reads
 * "no value" as "zero" and nothing on the page can correct them.
 */
export function withMoneyNotices(csv: string, notices: readonly string[]): string {
  if (notices.length === 0) return csv;
  return `${moneyNoticeCsvRows(notices).join("\n")}\n\n${csv}`;
}

// Export filename: `<key>-<YYYY-MM-DD>.csv` so downloads are self-dating and
// don't collide across days. `date` injectable for deterministic tests.
export function exportFileName(key: string | undefined, date: Date = new Date()): string {
  const iso = date.toISOString().slice(0, 10); // YYYY-MM-DD
  return `${key || "table"}-${iso}.csv`;
}

/** Browser download path shared by explicit, multi-page CSV exports. */
export function downloadCsv(csv: string, key: string): void {
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = exportFileName(key);
  anchor.click();
  URL.revokeObjectURL(url);
}
