/**
 * Report field registry (P-D.1) — the SINGLE source of truth for the custom
 * report builder. Each entry maps a stable `key` to its display label, group,
 * and a pure accessor over a joined Load row (Load + financials + driver +
 * customer). The builder UI, the run query's projection, and the CSV export all
 * read THIS list, so a field is defined once and can never drift between picker,
 * preview, and export.
 *
 * Money fields carry `money: true`; the value they return is integer CENTS and
 * is formatted (formatUSD) only at the render/CSV edge — never summed as a
 * string, never pre-formatted here. Dates return ISO strings; the edge formats.
 *
 * This is read-only projection over data the org already owns; the run endpoint
 * scopes it with withOrg(orgId), so RLS applies and no cross-tenant row leaks.
 */

/** The shape the run endpoint returns per load — a flat, fully-joined row the
 *  accessors read. Kept loose on the long tail; precise on what fields use. */
export interface ReportRow {
  id: string;
  loadNumber: string | null;
  status: string;
  origin: string | null;
  destination: string | null;
  vehicleInfo: string | null;
  vin: string | null;
  vehicleCount: number | null;
  pickupDate: string | null;
  deliveryDate: string | null;
  createdAt: string;
  paymentTerms: string | null;
  customerName: string | null;
  driver: { name: string | null } | null;
  customer: { name: string | null; mcNumber: string | null; email: string | null; phone: string | null } | null;
  /** Active Trip context. Trip money is the Trip total and repeats on each child Load row. */
  trip: {
    id: string;
    number: string;
    status: string;
    driverName: string | null;
    truck: string | null;
    trailer: string | null;
    plannedMiles: number | null;
    actualMiles: number | null;
    stopCount: number;
    loadCount: number;
    vehicleCount: number;
    grossCents: number | null;
    payCents: number | null;
    contributionCents: number | null;
  } | null;
  /** Per-Load facts used by the Trip closeout/evidence report. Null for a
   *  direct Load, because these movement counts are meaningful only inside the
   *  active Trip membership selected by the report runner. */
  tripEvidence: {
    movementCount: number;
    deliveredMovementCount: number;
    completedInspectionCount: number;
    documentCount: number;
    openExceptionCount: number;
    codRequired: boolean;
    /** Cash reported under THIS Trip only. A CodCollection is Load-grain and
     *  carries its own Trip scope, so a report collected on another Trip (or on
     *  Direct work) is NOT this Trip's money — it stays null here and is
     *  declared by `codOutsideTrip` instead. */
    codReportedCents: number | null;
    /** A COD report exists for this Load but belongs to another Trip / Direct
     *  work. Reported explicitly so a re-added Load's cash is never silently
     *  claimed by, nor silently missing from, this Trip's closeout. */
    codOutsideTrip: boolean;
    /** A driver DID report cash on this Trip, but the stored amount failed money
     *  validation. The report exists (never call this "Missing"); only the
     *  amount is unknown. */
    codAmountUnverified: boolean;
  } | null;
  financials: {
    grossRate: number | null; // cents
    /** Where `grossRate` came from: the Confirmed LoadCompensation allocation,
     *  or the legacy per-Load Financials fallback. Null when no rate is known.
     *  A Trip summary refuses non-Confirmed money, so a row that quotes a
     *  legacy rate must say so or the same artifact carries two vocabularies. */
    grossRateBasis: "confirmed" | "legacy" | null;
    driverPay: number | null; // cents
    netProfit: number | null; // cents
    invoiceStatus: string | null;
    invoiceNumber: string | null;
    dueDate: string | null;
    paidDate: string | null;
  } | null;
}

export type ReportGroup = "Order" | "Trip" | "Vehicle" | "Pickup" | "Delivery" | "Driver" | "Broker" | "Payment" | "Evidence";

export interface ReportField {
  key: string; // stable id used in the saved config + CSV header
  label: string; // human header
  group: ReportGroup;
  money?: boolean; // value is integer cents → format with formatUSD at the edge
  /** Pure accessor → the raw cell value. number for money (cents), string|null
   *  otherwise. The edge decides formatting; accessors never format. */
  get: (r: ReportRow) => string | number | null;
}

const d = (iso: string | null): string | null => (iso ? new Date(iso).toISOString().slice(0, 10) : null);

/**
 * The registry. Grouped to mirror how a dispatcher/accountant thinks (and how
 * Ship.Cars' builder groups them). Order matters for default column order.
 */
export const REPORT_FIELDS: ReportField[] = [
  // ── Order ──
  { key: "loadNumber", label: "Order ID", group: "Order", get: (r) => r.loadNumber },
  { key: "status", label: "Status", group: "Order", get: (r) => r.status },
  { key: "createdAt", label: "Created", group: "Order", get: (r) => d(r.createdAt) },
  // ── Trip ──
  { key: "tripNumber", label: "Trip number", group: "Trip", get: (r) => r.trip?.number ?? null },
  { key: "tripStatus", label: "Trip status", group: "Trip", get: (r) => r.trip?.status ?? null },
  { key: "tripDriver", label: "Trip driver", group: "Trip", get: (r) => r.trip?.driverName ?? null },
  { key: "tripTruck", label: "Truck", group: "Trip", get: (r) => r.trip?.truck ?? null },
  { key: "tripTrailer", label: "Trailer", group: "Trip", get: (r) => r.trip?.trailer ?? null },
  { key: "tripPlannedMiles", label: "Trip planned miles", group: "Trip", get: (r) => r.trip?.plannedMiles ?? null },
  { key: "tripActualMiles", label: "Trip actual miles", group: "Trip", get: (r) => r.trip?.actualMiles ?? null },
  { key: "tripStops", label: "Trip stops", group: "Trip", get: (r) => r.trip?.stopCount ?? null },
  { key: "tripLoads", label: "Trip loads", group: "Trip", get: (r) => r.trip?.loadCount ?? null },
  { key: "tripVehicles", label: "Trip vehicles", group: "Trip", get: (r) => r.trip?.vehicleCount ?? null },
  { key: "tripGross", label: "Trip gross (Trip total)", group: "Trip", money: true, get: (r) => r.trip?.grossCents ?? null },
  { key: "tripPay", label: "Trip pay (Trip total)", group: "Trip", money: true, get: (r) => r.trip?.payCents ?? null },
  { key: "tripContribution", label: "Trip contribution (Trip total)", group: "Trip", money: true, get: (r) => r.trip?.contributionCents ?? null },
  // ── Vehicle ──
  { key: "vehicleInfo", label: "Year/Make/Model", group: "Vehicle", get: (r) => r.vehicleInfo },
  { key: "vin", label: "VIN", group: "Vehicle", get: (r) => r.vin },
  { key: "vehicleCount", label: "# Vehicles", group: "Vehicle", get: (r) => r.vehicleCount },
  // ── Pickup ──
  { key: "origin", label: "Origin", group: "Pickup", get: (r) => r.origin },
  { key: "pickupDate", label: "Pickup date", group: "Pickup", get: (r) => d(r.pickupDate) },
  // ── Delivery ──
  { key: "destination", label: "Destination", group: "Delivery", get: (r) => r.destination },
  { key: "deliveryDate", label: "Delivery date", group: "Delivery", get: (r) => d(r.deliveryDate) },
  // ── Driver ──
  { key: "driverName", label: "Driver", group: "Driver", get: (r) => r.driver?.name ?? null },
  // ── Broker ──
  { key: "broker", label: "Broker", group: "Broker", get: (r) => r.customer?.name ?? r.customerName },
  { key: "brokerMC", label: "MC# / DOT#", group: "Broker", get: (r) => r.customer?.mcNumber ?? null },
  { key: "brokerEmail", label: "AP email", group: "Broker", get: (r) => r.customer?.email ?? null },
  { key: "brokerPhone", label: "Phone", group: "Broker", get: (r) => r.customer?.phone ?? null },
  // ── Payment (money = integer cents) ──
  { key: "rate", label: "Rate", group: "Payment", money: true, get: (r) => r.financials?.grossRate ?? null },
  {
    key: "rateBasis",
    label: "Rate basis",
    group: "Payment",
    get: (r) => {
      const basis = r.financials?.grossRateBasis ?? null;
      if (basis === "confirmed") return "Confirmed allocation";
      if (basis === "legacy") return "Unconfirmed legacy rate";
      return null;
    },
  },
  { key: "driverPay", label: "Direct-load carrier pay", group: "Payment", money: true, get: (r) => r.financials?.driverPay ?? null },
  { key: "netProfit", label: "Direct-load contribution", group: "Payment", money: true, get: (r) => r.financials?.netProfit ?? null },
  { key: "paymentTerms", label: "Terms", group: "Payment", get: (r) => r.paymentTerms },
  { key: "invoiceStatus", label: "Invoice status", group: "Payment", get: (r) => r.financials?.invoiceStatus ?? null },
  { key: "invoiceNumber", label: "Invoice #", group: "Payment", get: (r) => r.financials?.invoiceNumber ?? null },
  { key: "dueDate", label: "Due date", group: "Payment", get: (r) => d(r.financials?.dueDate ?? null) },
  { key: "paidDate", label: "Paid date", group: "Payment", get: (r) => d(r.financials?.paidDate ?? null) },
  // ── Evidence / closeout (active Trip membership only) ──
  {
    key: "tripMovementProgress",
    label: "Vehicles delivered",
    group: "Evidence",
    get: (r) => r.tripEvidence
      ? `${r.tripEvidence.deliveredMovementCount}/${r.tripEvidence.movementCount}`
      : null,
  },
  {
    key: "tripDeliveryEvidence",
    label: "Delivery evidence",
    group: "Evidence",
    get: (r) => r.tripEvidence
      ? (tripDeliveryEvidenceComplete(r.tripEvidence) ? "Complete" : "Missing")
      : null,
  },
  { key: "tripDocuments", label: "Attached documents", group: "Evidence", get: (r) => r.tripEvidence?.documentCount ?? null },
  { key: "tripOpenExceptions", label: "Open exceptions", group: "Evidence", get: (r) => r.tripEvidence?.openExceptionCount ?? null },
  {
    key: "tripCodStatus",
    label: "COD report",
    group: "Evidence",
    get: (r) => {
      if (!r.tripEvidence) return null;
      if (r.tripEvidence.codReportedCents != null) return "Reported";
      // A report whose amount failed validation still EXISTS — never call the
      // driver's report missing because the office cannot read the number.
      if (r.tripEvidence.codAmountUnverified) return "Reported — amount unverified";
      // A report scoped to another Trip / Direct work is NOT this Trip's cash,
      // and it is not a missing report either. Name the third outcome.
      if (r.tripEvidence.codOutsideTrip) return "Collected outside this Trip";
      if (!r.tripEvidence.codRequired) return "Not required";
      return "Missing";
    },
  },
  { key: "tripCodCollected", label: "COD reported", group: "Evidence", money: true, get: (r) => r.tripEvidence?.codReportedCents ?? null },
];

/** key → field, for fast lookup when projecting a chosen field set. */
export const FIELD_BY_KEY: Record<string, ReportField> = Object.fromEntries(
  REPORT_FIELDS.map((f) => [f.key, f])
);

/** Groups in display order, each with its fields — drives the picker layout. */
export const FIELD_GROUPS: { group: ReportGroup; fields: ReportField[] }[] = (
  ["Order", "Trip", "Vehicle", "Pickup", "Delivery", "Driver", "Broker", "Payment", "Evidence"] as ReportGroup[]
).map((group) => ({ group, fields: REPORT_FIELDS.filter((f) => f.group === group) }));

// ── Filters + report request shape (shared by the page, the run endpoint, and
//    later the saved-template config in D.2) ──

export interface ReportFilters {
  createdFrom?: string | null; // ISO date (yyyy-mm-dd)
  createdTo?: string | null;
  deliveredFrom?: string | null;
  deliveredTo?: string | null;
  status?: string[] | null; // load statuses to include; empty/absent = all
  driverId?: string | null;
  invoiceStatus?: string[] | null;
  /** Exact active Trip membership. Row reports only; summary mode deliberately
   *  excludes Trip Loads and therefore refuses this filter server-side. */
  tripId?: string | null;
}

/** A completed inspection covers one active Trip vehicle. A multi-vehicle Load
 * is closeout-ready only when every movement has completed delivery evidence. */
export function tripDeliveryEvidenceComplete(
  evidence: ReportRow["tripEvidence"]
): boolean {
  return Boolean(
    evidence &&
    evidence.movementCount > 0 &&
    evidence.completedInspectionCount >= evidence.movementCount
  );
}

export interface ReportRequest {
  fields: string[]; // ordered field keys (subset of REPORT_FIELDS)
  filters: ReportFilters;
  sort?: { key: string; desc: boolean } | null;
  // Summary mode (P-C.2): when present (1-2 whitelisted dimension keys), the run
  // endpoint aggregates (groupBy + SUM) instead of returning rows. Absent/empty →
  // the row-level path is byte-identical. Dimension whitelist + SQL live in
  // src/lib/report-aggregate.ts; the values here are the same AggDim union.
  groupBy?: string[] | null;
}

/** Validate + normalize a requested field list to known keys, preserving order
 *  and dropping unknowns (defense against a stale/forged config). */
export function resolveFields(keys: string[]): ReportField[] {
  return keys.map((k) => FIELD_BY_KEY[k]).filter((f): f is ReportField => !!f);
}

/**
 * Build CSV text from chosen fields + rows. Money cells are emitted as a plain
 * decimal dollar STRING (cents/100, 2dp) so a spreadsheet sums them numerically;
 * everything else is the accessor value. Every cell is RFC-4180 quoted/escaped.
 */
// A leading =, +, -, @ (or a leading tab/CR that a spreadsheet strips before
// parsing) makes Excel/Sheets evaluate the cell as a FORMULA. Our text cells
// cross a trust boundary (broker-supplied names/emails, AI-extracted
// vehicleInfo/VIN), so a broker named `=HYPERLINK("http://evil",…)` would run on
// open. Prefix such TEXT cells with an apostrophe to neutralize them — never the
// money cells (they're numeric strings like "3300.00" and must stay summable).
const FORMULA_LEAD = /^[=+\-@\t\r]/;
function csvSafeText(s: string): string {
  return FORMULA_LEAD.test(s) ? `'${s}` : s;
}

export function rowsToCsv(fields: ReportField[], rows: ReportRow[]): string {
  // RFC-4180: quote a cell if it contains a comma, quote, CR, or LF; double inner
  // quotes. (\r added — a bare carriage return inside a field also requires it.)
  const quote = (s: string): string => (/[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
  const escText = (v: string | number | null): string => quote(csvSafeText(v === null || v === undefined ? "" : String(v)));
  const header = fields.map((f) => quote(f.label)).join(",");
  const body = rows.map((r) =>
    fields
      .map((f) => {
        const v = f.get(r);
        // Money: cents → plain decimal dollars, kept NUMERIC (no formula-guard) so
        // spreadsheets sum it. Null money → empty cell (not "0.00").
        if (f.money) return typeof v === "number" ? quote((v / 100).toFixed(2)) : "";
        return escText(v);
      })
      .join(",")
  );
  return [header, ...body].join("\n");
}

// ── Summary-mode (aggregation) CSV ──────────────────────────────────────────
// A summary run returns aggregated GROUPS (dims + summed cents + count), not
// ReportRows. rowsToCsv can't serialize them (no ReportField accessors), so this
// sibling reuses the SAME quote/csvSafeText/cents→decimal conventions rowsToCsv
// uses (money numeric+summable, text formula-guarded) over the group shape.

/** One aggregated group as it travels on the wire from POST /api/reports/run in
 *  summary mode — the same shape as report-aggregate.ts's AggGroup, redeclared
 *  here so this client-safe module has no server import. Dimension values land
 *  under their dim key (all optional); money is integer cents; loadCount is a
 *  plain integer. */
export interface SummaryGroup {
  month?: string;
  customer?: string;
  driver?: string;
  status?: string;
  invoiceStatus?: string;
  grossCents: number;
  driverPayCents: number;
  netCents: number;
  loadCount: number;
}

/** The whitelisted summary dimensions (mirror AGG_DIMS in report-aggregate.ts —
 *  the run route validates against that enum, so this vocab must match its keys).
 *  Canonical client-safe home (P5): the page's dim selects, the template/preset
 *  resolver, and SUMMARY_DIM_LABELS below all read this ONE list. */
export const SUMMARY_DIMS = ["month", "customer", "driver", "status", "invoiceStatus"] as const;
export type SummaryDim = (typeof SUMMARY_DIMS)[number];

/** Human column labels for each summary dimension (the CSV/preview header). */
export const SUMMARY_DIM_LABELS: Record<string, string> = {
  month: "Month",
  customer: "Customer",
  driver: "Driver",
  status: "Status",
  invoiceStatus: "Invoice status",
};

/** Render a first-of-month 'YYYY-MM-DD' as "Mon YYYY" (e.g. "Jan 2026") for
 *  display/CSV. Parses the date-day string with UTC components so it agrees with
 *  the app's date authority (no local-zone off-by-one). Non-date input passes
 *  through unchanged. */
const MON3 = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export function formatMonthLabel(dayString: string | undefined): string {
  if (!dayString || !/^\d{4}-\d{2}-\d{2}$/.test(dayString)) return dayString ?? "";
  const [y, m] = dayString.split("-").map(Number);
  if (!m || m < 1 || m > 12) return dayString;
  return `${MON3[m - 1]} ${y}`;
}

/**
 * Build CSV text for a summary (aggregation) run: the chosen dimension columns
 * (in the requested order), then explicitly direct-load-only money columns
 * (numeric decimal dollars, summable) and a direct Load count. Completed Trip
 * economics live in Trip performance and are deliberately not repeated here.
 * Money conversion uses the same cents/100-2dp rule as rowsToCsv; text dim
 * cells go through the formula guard.
 */
export function summaryToCsv(dims: string[], groups: SummaryGroup[]): string {
  const quote = (s: string): string => (/[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
  const escText = (v: string): string => quote(csvSafeText(v));
  const header = [
    ...dims.map((d) => quote(SUMMARY_DIM_LABELS[d] ?? d)),
    "Direct-load gross",
    "Direct-load carrier pay",
    "Direct-load contribution",
    "Direct loads",
  ].join(",");
  const body = groups.map((g) => {
    const dimCells = dims.map((d) => {
      const raw = d === "month" ? formatMonthLabel(g.month) : ((g as unknown as Record<string, unknown>)[d] as string | undefined) ?? "";
      return escText(raw);
    });
    return [
      ...dimCells,
      quote((g.grossCents / 100).toFixed(2)),
      quote((g.driverPayCents / 100).toFixed(2)),
      quote((g.netCents / 100).toFixed(2)),
      String(g.loadCount),
    ].join(",");
  });
  return [header, ...body].join("\n");
}

/**
 * Which dims should LABEL/shape the currently-rendered summary preview: the dims
 * that PRODUCED the results (the server echoes them back with the groups) when a
 * run exists, else the live picker dims (nothing rendered yet). Adversarial-review
 * FIX C: the footer/columns must never read the LIVE selects while the table still
 * shows the LAST RUN — that labeled month-grouped data "Grouped by Driver". One
 * shared derivation for the footer label, the column builder, and the CSV.
 */
export function displayedSummaryDims(
  ranDims: readonly string[] | null | undefined,
  liveDims: readonly string[]
): readonly string[] {
  return ranDims ?? liveDims;
}
