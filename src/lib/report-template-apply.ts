/**
 * Pure resolver for applying a saved report template (or starter preset) into
 * the builder (P5 #28 auto-run). Extracted from reports/page.tsx so the
 * "what state does this config produce" logic is unit-testable and the page's
 * applyTemplate can RUN the report immediately with the RESOLVED values —
 * React state updates are async, so auto-run must never read builder state
 * right after setting it (it would run the PREVIOUS config).
 *
 * CLIENT-SAFE (C-8): imports only the zero-server-import report-fields registry.
 */
import {
  resolveFields,
  type ReportFilters,
  type SummaryDim,
  SUMMARY_DIMS,
} from "./report-fields";

/** The persisted template config shape (mirrors /api/report-templates). */
export interface ReportTemplateConfig {
  fields: string[];
  filters: ReportFilters;
  sort?: { key: string; desc: boolean } | null;
  groupBy?: string[] | null;
}

/** Editable builder filter state (mirrors reports/page.tsx FilterState). */
export interface ReportFilterState {
  createdFrom: string;
  createdTo: string;
  deliveredFrom: string;
  deliveredTo: string;
  status: string[];
  invoiceStatus: string[];
  driverId: string;
}

export interface ResolvedTemplate {
  /** Field keys filtered through the registry (unknown/stale keys dropped). */
  keys: string[];
  /** The editable filter state the builder should show. */
  filterState: ReportFilterState;
  /** The wire filters the auto-run should POST (derived from filterState). */
  wire: ReportFilters;
  /** Whitelisted summary dims; empty = row-level template. */
  dims: SummaryDim[];
  /** True when a saved driverId was dropped because the driver no longer exists. */
  driverCleared: boolean;
}

/**
 * Resolve a stored config against the live driver list. Never trusts the
 * stored JSON: unknown field keys are dropped (resolveFields), non-whitelisted
 * dims are dropped, and a driverId that no longer exists is cleared (otherwise
 * the dropdown shows "All drivers" while state silently filters by a dead id —
 * an empty report with no visible cause).
 */
export function resolveTemplateConfig(
  cfg: ReportTemplateConfig | null | undefined,
  drivers: readonly { id: string }[]
): ResolvedTemplate {
  const safe = cfg && typeof cfg === "object" ? cfg : { fields: [], filters: {} as ReportFilters };
  const keys = resolveFields(safe.fields ?? []).map((f) => f.key);
  const cf = safe.filters ?? {};
  let driverId = cf.driverId ?? "";
  let driverCleared = false;
  if (driverId && !drivers.some((d) => d.id === driverId)) {
    driverId = "";
    driverCleared = true;
  }
  const filterState: ReportFilterState = {
    createdFrom: cf.createdFrom ?? "",
    createdTo: cf.createdTo ?? "",
    deliveredFrom: cf.deliveredFrom ?? "",
    deliveredTo: cf.deliveredTo ?? "",
    status: cf.status ?? [],
    invoiceStatus: cf.invoiceStatus ?? [],
    driverId,
  };
  const wire: ReportFilters = {
    createdFrom: filterState.createdFrom || undefined,
    createdTo: filterState.createdTo || undefined,
    deliveredFrom: filterState.deliveredFrom || undefined,
    deliveredTo: filterState.deliveredTo || undefined,
    status: filterState.status.length ? filterState.status : undefined,
    invoiceStatus: filterState.invoiceStatus.length ? filterState.invoiceStatus : undefined,
    driverId: filterState.driverId || undefined,
  };
  // Whitelist + dedupe + cap at 2 (gatekeep F6) — the save route already
  // enforces this, but the Json column isn't validated on read: a hand-edited
  // row with [month, month] or 3 dims must degrade to a valid run request,
  // not a 400 right after "Loaded — running…".
  const dims = [
    ...new Set(
      (safe.groupBy ?? []).filter((d): d is SummaryDim => SUMMARY_DIMS.includes(d as SummaryDim))
    ),
  ].slice(0, 2);
  return { keys, filterState, wire, dims, driverCleared };
}
