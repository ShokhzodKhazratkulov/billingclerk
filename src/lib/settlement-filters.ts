/**
 * Settlements HISTORY filters (P-BILLING.filters) — pure predicate over the
 * statement-history array in settlements-section.tsx, styled after
 * lib/dispatch-filters.ts. Two facets composed together: a text search
 * (driver name / status / immutable id / statement number) AND a Status
 * multi-select (Draft/Finalized/Paid/Voided — the real
 * settlementStatusVariant-backed lifecycle values).
 */

/** The 4 real settlement lifecycle values (mirrors settlementStatusVariant's
 *  switch in lib/status-colors.ts — Draft is the fallback for an unset/legacy
 *  status, so it's listed explicitly here too). */
export const SETTLEMENT_STATUS_OPTIONS = ["Draft", "Finalized", "Paid", "Voided"] as const;
export type SettlementStatus = (typeof SETTLEMENT_STATUS_OPTIONS)[number];

export interface SettlementHistoryFilters {
  query: string;         // free-text match on driver/status/id/statement number
  statuses: SettlementStatus[]; // empty = any
}

export const EMPTY_SETTLEMENT_FILTERS: SettlementHistoryFilters = { query: "", statuses: [] };

const STATUS_VALUES: readonly SettlementStatus[] = SETTLEMENT_STATUS_OPTIONS;

/** A minimal statement shape this filter reads. */
export interface FilterableStatement {
  id?: string | null;
  statementNumber?: number | null;
  driver?: { name: string } | null;
  status?: string | null;
}

/** Does `s` match the free-text query? Driver/status preserve the old visible
 *  table search; immutable id/statement number make audit source links land on
 *  the exact row without adding a display-only hidden column. */
function matchesQuery(s: FilterableStatement, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  const name = (s.driver?.name ?? "").toLowerCase();
  const status = (s.status ?? "Draft").toLowerCase();
  const id = (s.id ?? "").toLowerCase();
  const statementNumber = s.statementNumber == null ? "" : String(s.statementNumber);
  return name.includes(q) || status.includes(q) || id.includes(q) || statementNumber.includes(q);
}

/** Are any filters active? Drives the Clear affordance + active-pill row. */
export function hasActiveSettlementFilters(f: SettlementHistoryFilters): boolean {
  return f.query.trim().length > 0 || f.statuses.length > 0;
}

/** The single predicate the history table reads. AND across facets (must match
 *  the query AND be one of the selected statuses); OR within the status facet. */
export function passesSettlementFilters(s: FilterableStatement, f: SettlementHistoryFilters): boolean {
  if (!matchesQuery(s, f.query)) return false;
  if (f.statuses.length > 0) {
    const status = (s.status ?? "Draft") as SettlementStatus;
    if (!f.statuses.includes(status)) return false;
  }
  return true;
}

/** Convenience: filter a whole list. */
export function applySettlementFilters<T extends FilterableStatement>(
  rows: T[],
  f: SettlementHistoryFilters
): T[] {
  if (!hasActiveSettlementFilters(f)) return rows;
  return rows.filter((s) => passesSettlementFilters(s, f));
}

/** URL codec for the status selection: `?hstatus=Finalized,Paid` — a bare
 *  comma-joined list, same pattern/rationale as customer-filters'
 *  agingBucketsCodec (one facet, one closed enum — no JSON blob needed). */
export const settlementStatusesCodec = {
  encode: (statuses: SettlementStatus[]): string | null => (statuses.length ? statuses.join(",") : null),
  decode: (raw: string): SettlementStatus[] | null => {
    const parts = raw.split(",").map((s) => s.trim()).filter(Boolean);
    if (parts.length === 0) return null;
    if (!parts.every((p) => STATUS_VALUES.includes(p as SettlementStatus))) return null;
    return [...new Set(parts)] as SettlementStatus[];
  },
};
