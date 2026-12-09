/**
 * Client-safe Trip report presets and summary math.
 *
 * One tenant-scoped row run powers every preset. Switching presets only changes
 * the projection, so dispatchers get an immediate preview without three network
 * requests. Money remains integer cents; unknown compensation stays null.
 */
import { MoneyError, roundCents, roundSignedCents, toCSVDecimal } from "./money";
import {
  resolveFields,
  rowsToCsv,
  tripDeliveryEvidenceComplete,
  type ReportRow,
} from "./report-fields";
import { csvEscape, moneyNoticeCsvRows } from "./table-export";

export type TripReportPresetKey = "run-sheet" | "profitability" | "closeout";

export interface TripReportPreset {
  key: TripReportPresetKey;
  name: string;
  description: string;
  fields: readonly string[];
}

export const TRIP_REPORT_PRESETS: readonly TripReportPreset[] = [
  {
    key: "run-sheet",
    name: "Run sheet",
    description: "Driver, equipment, route, customer, vehicle, and timing in one manifest.",
    fields: [
      "loadNumber", "status", "tripDriver", "tripTruck", "tripTrailer", "broker",
      "origin", "pickupDate", "destination", "deliveryDate", "vehicleInfo", "vin",
      "vehicleCount",
    ],
  },
  {
    key: "profitability",
    name: "Profitability",
    description: "Confirmed Trip economics plus the rate, rate basis, and invoice state of every Load.",
    fields: [
      "loadNumber", "broker", "vehicleCount", "rate", "rateBasis", "invoiceStatus",
      "invoiceNumber", "dueDate", "paidDate",
    ],
  },
  {
    key: "closeout",
    name: "Closeout & evidence",
    description: "Delivery progress, evidence, exceptions, COD reports, and invoice readiness.",
    fields: [
      "loadNumber", "status", "vin", "tripMovementProgress", "tripDeliveryEvidence",
      "tripDocuments", "tripOpenExceptions", "tripCodStatus", "tripCodCollected",
      "invoiceStatus",
    ],
  },
];

/** Registry field union sent once by useTripReport. Preserves first-seen order. */
export const TRIP_REPORT_ALL_FIELDS: readonly string[] = [
  ...new Set(TRIP_REPORT_PRESETS.flatMap((preset) => preset.fields)),
];

export function tripReportPreset(key: TripReportPresetKey): TripReportPreset {
  const preset = TRIP_REPORT_PRESETS.find((candidate) => candidate.key === key);
  if (!preset) throw new Error(`Unknown Trip report preset ${key}`);
  return preset;
}

export interface TripReportSummary {
  tripId: string | null;
  tripStatus: string | null;
  driverName: string | null;
  truck: string | null;
  trailer: string | null;
  rowCount: number;
  vehicleCount: number | null;
  stopCount: number | null;
  plannedMiles: number | null;
  actualMiles: number | null;
  mileageBasis: "actual" | "planned" | null;
  mileage: number | null;
  grossCents: number | null;
  driverPayCents: number | null;
  contributionCents: number | null;
  grossPerMileCents: number | null;
  contributionPerMileCents: number | null;
  deliveredMovementCount: number;
  movementCount: number;
  evidenceReadyLoadCount: number;
  documentCount: number;
  openExceptionCount: number;
  codRequiredCount: number;
  codReportedCount: number;
  codReportedCents: number | null;
  /** Loads whose COD cash was collected on another Trip / Direct work. Their
   *  money is deliberately NOT in codReportedCents — it is not this Trip's. */
  codOutsideTripCount: number;
  /** Loads where the driver DID report cash on this Trip but the stored amount
   *  failed validation. Counted as required and NOT as reported money — the
   *  report exists, the amount does not. */
  codUnverifiedCount: number;
  /** Rows whose Rate came from the legacy per-Load Financials instead of a
   *  Confirmed allocation. The Trip totals above refuse non-Confirmed money, so
   *  this count is what reconciles the summary with the rows. */
  unconfirmedRateRowCount: number;
}

function addCents(total: number, value: number, label: string): number {
  if (!Number.isSafeInteger(value)) {
    throw new MoneyError(`${label} must be safe integer cents`);
  }
  const next = total + value;
  if (!Number.isSafeInteger(next)) {
    throw new MoneyError(`${label} exceeds safe integer cents`);
  }
  return next;
}

function nonnegativeInteger(value: number | null, label: string): number | null {
  if (value == null) return null;
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error(`${label} must be a non-negative safe integer`);
  }
  return value;
}

/**
 * Summarize one exact-Trip response. Trip totals are read ONCE from the
 * confirmed TripCompensation context, never summed from repeated child rows.
 */
export function summarizeTripReportRows(rows: readonly ReportRow[]): TripReportSummary {
  const firstTrip = rows[0]?.trip ?? null;
  const seenLoads = new Set<string>();
  let movementCount = 0;
  let deliveredMovementCount = 0;
  let evidenceReadyLoadCount = 0;
  let documentCount = 0;
  let openExceptionCount = 0;
  let codRequiredCount = 0;
  let codReportedCount = 0;
  let codReportedTotal = 0;
  let codOutsideTripCount = 0;
  let codUnverifiedCount = 0;
  let unconfirmedRateRowCount = 0;

  for (const row of rows) {
    if (seenLoads.has(row.id)) throw new Error(`Trip report repeats Load ${row.id}`);
    seenLoads.add(row.id);
    if (!row.trip || !firstTrip || row.trip.id !== firstTrip.id) {
      throw new Error("Trip report rows do not share one exact Trip");
    }
    const evidence = row.tripEvidence;
    if (!evidence) throw new Error(`Trip report Load ${row.id} has no Trip evidence context`);
    movementCount += evidence.movementCount;
    deliveredMovementCount += evidence.deliveredMovementCount;
    documentCount += evidence.documentCount;
    openExceptionCount += evidence.openExceptionCount;
    if (tripDeliveryEvidenceComplete(evidence)) evidenceReadyLoadCount += 1;
    if (row.financials?.grossRateBasis === "legacy") unconfirmedRateRowCount += 1;
    // Counted for every Load, required or not: cash reported against another
    // Trip must be visible here rather than absorbed into this Trip's total.
    if (evidence.codOutsideTrip) codOutsideTripCount += 1;
    // A driver's report whose amount failed validation is neither a collected
    // amount nor a missing report; it gets its own line.
    if (evidence.codAmountUnverified) codUnverifiedCount += 1;
    if (evidence.codRequired) {
      codRequiredCount += 1;
      if (evidence.codReportedCents != null) {
        codReportedCount += 1;
        codReportedTotal = addCents(
          codReportedTotal,
          evidence.codReportedCents,
          "Trip COD reported total"
        );
      }
    }
  }

  const plannedMiles = nonnegativeInteger(firstTrip?.plannedMiles ?? null, "plannedMiles");
  const actualMiles = nonnegativeInteger(firstTrip?.actualMiles ?? null, "actualMiles");
  const mileageBasis = actualMiles != null ? "actual" : plannedMiles != null ? "planned" : null;
  const mileage = actualMiles ?? plannedMiles;
  const grossCents = firstTrip?.grossCents ?? null;
  const contributionCents = firstTrip?.contributionCents ?? null;

  return {
    tripId: firstTrip?.id ?? null,
    tripStatus: firstTrip?.status ?? null,
    driverName: firstTrip?.driverName ?? null,
    truck: firstTrip?.truck ?? null,
    trailer: firstTrip?.trailer ?? null,
    rowCount: rows.length,
    vehicleCount: firstTrip?.vehicleCount ?? null,
    stopCount: firstTrip?.stopCount ?? null,
    plannedMiles,
    actualMiles,
    mileageBasis,
    mileage,
    grossCents,
    driverPayCents: firstTrip?.payCents ?? null,
    contributionCents,
    grossPerMileCents:
      grossCents != null && mileage != null && mileage > 0
        ? roundCents(grossCents / mileage)
        : null,
    contributionPerMileCents:
      contributionCents != null && mileage != null && mileage > 0
        ? roundSignedCents(contributionCents / mileage)
        : null,
    deliveredMovementCount,
    movementCount,
    evidenceReadyLoadCount,
    documentCount,
    openExceptionCount,
    codRequiredCount,
    codReportedCount,
    codReportedCents: codReportedCount > 0 ? codReportedTotal : null,
    codOutsideTripCount,
    codUnverifiedCount,
    unconfirmedRateRowCount,
  };
}

/**
 * ONE metric list per preset, read by the screen tiles, the print sheet, AND the
 * CSV summary block. It used to be two hand-maintained lists, and the CSV
 * exported two money metrics (gross/mile, contribution/mile) that no rendered
 * surface showed — money leaving the system unreviewed. Sharing the list makes
 * that divergence impossible rather than merely fixed once.
 *
 * Values stay raw (integer cents / integers / short strings); each edge formats:
 * screen with formatUSD + `emptyLabel`, CSV with toCSVDecimal and a blank cell
 * for unknown money so a spreadsheet can never read it as 0.00.
 */
export type TripReportMetricKind = "money" | "count" | "text";

export interface TripReportMetric {
  label: string;
  kind: TripReportMetricKind;
  /** money → integer cents · count → integer · text → string. null = unknown. */
  value: number | string | null;
  /** What a rendered surface prints when `value` is null. Never "$0.00". */
  emptyLabel: string;
  detail?: string;
}

function mileageDetail(summary: TripReportSummary): string {
  if (summary.mileage == null || summary.mileageBasis == null) return "Mileage not available";
  return `${summary.mileage.toLocaleString()} ${summary.mileageBasis} miles`;
}

export function tripReportMetrics(
  preset: TripReportPresetKey,
  summary: TripReportSummary
): TripReportMetric[] {
  if (preset === "profitability") {
    const detail = mileageDetail(summary);
    return [
      { label: "Confirmed Trip gross", kind: "money", value: summary.grossCents, emptyLabel: "Not confirmed" },
      { label: "Confirmed driver pay", kind: "money", value: summary.driverPayCents, emptyLabel: "Not confirmed" },
      { label: "Confirmed contribution", kind: "money", value: summary.contributionCents, emptyLabel: "Not confirmed" },
      { label: "Mileage basis", kind: "text", value: summary.mileageBasis, emptyLabel: "Not available" },
      { label: "Mileage", kind: "count", value: summary.mileage, emptyLabel: "Not available" },
      { label: "Gross per mile", kind: "money", value: summary.grossPerMileCents, emptyLabel: "Not available", detail },
      { label: "Contribution per mile", kind: "money", value: summary.contributionPerMileCents, emptyLabel: "Not available", detail },
      {
        label: "Loads on unconfirmed rates",
        kind: "text",
        value: `${summary.unconfirmedRateRowCount}/${summary.rowCount}`,
        emptyLabel: "Not available",
        detail: summary.unconfirmedRateRowCount > 0
          ? "Those row rates are legacy Load rates, not the Confirmed Trip basis."
          : "Every row rate comes from a Confirmed allocation.",
      },
    ];
  }
  if (preset === "closeout") {
    return [
      { label: "Vehicles delivered", kind: "text", value: `${summary.deliveredMovementCount}/${summary.movementCount}`, emptyLabel: "Not available" },
      { label: "Loads with delivery evidence", kind: "text", value: `${summary.evidenceReadyLoadCount}/${summary.rowCount}`, emptyLabel: "Not available" },
      { label: "Attached documents", kind: "count", value: summary.documentCount, emptyLabel: "Not available" },
      { label: "Open exceptions", kind: "count", value: summary.openExceptionCount, emptyLabel: "Not available" },
      {
        label: "COD reports",
        kind: "text",
        value: summary.codRequiredCount === 0 ? null : `${summary.codReportedCount}/${summary.codRequiredCount}`,
        emptyLabel: "Not required",
      },
      { label: "COD reported", kind: "money", value: summary.codReportedCents, emptyLabel: "Not reported" },
      {
        label: "COD collected outside this Trip",
        kind: "count",
        value: summary.codOutsideTripCount,
        emptyLabel: "Not available",
        detail: summary.codOutsideTripCount > 0
          ? "That cash belongs to another Trip or to Direct work and is excluded above."
          : undefined,
      },
      {
        label: "COD amounts unverified",
        kind: "count",
        value: summary.codUnverifiedCount,
        emptyLabel: "Not available",
        detail: summary.codUnverifiedCount > 0
          ? "The driver reported, but the stored amount failed validation and is excluded above."
          : undefined,
      },
    ];
  }
  return [
    { label: "Loads", kind: "count", value: summary.rowCount, emptyLabel: "Not available" },
    { label: "Vehicles", kind: "count", value: summary.vehicleCount, emptyLabel: "Not available" },
    { label: "Stops", kind: "count", value: summary.stopCount, emptyLabel: "Not available" },
    { label: "Driver", kind: "text", value: summary.driverName, emptyLabel: "Unassigned" },
    { label: "Truck", kind: "text", value: summary.truck, emptyLabel: "Unassigned" },
    { label: "Trailer", kind: "text", value: summary.trailer, emptyLabel: "Unassigned" },
    { label: "Planned miles", kind: "count", value: summary.plannedMiles, emptyLabel: "Not available" },
    { label: "Actual miles", kind: "count", value: summary.actualMiles, emptyLabel: "Not available" },
  ];
}

export interface TripReportCsvIdentity {
  tripNumber: string;
  tripName?: string | null;
}

/** One CSV metric cell. Unknown MONEY is a blank cell — never "0.00" — while an
 *  unknown count/label prints its honest words ("Not required", "Unassigned"). */
function metricCsvCell(metric: TripReportMetric): string {
  if (metric.kind === "money") {
    return typeof metric.value === "number" ? toCSVDecimal(metric.value) : "";
  }
  if (metric.value == null) return csvEscape(metric.emptyLabel);
  return typeof metric.value === "number" ? String(metric.value) : csvEscape(metric.value);
}

/** CSV keeps authoritative Trip totals in a one-time summary block, not on
 * every child Load row where an innocent SUM would multiply the Trip money.
 * The metric block is the SAME list the screen and print sheet render, and any
 * degraded-money notice travels with the export so a blank money cell is never
 * mistaken for an amount of zero. */
export function tripReportCsv(
  identity: TripReportCsvIdentity,
  preset: TripReportPreset,
  rows: readonly ReportRow[],
  summary: TripReportSummary,
  notices: readonly string[] = []
): string {
  const identityRows: Array<[string, string]> = [
    ["Trip", identity.tripName ? `${identity.tripNumber} · ${identity.tripName}` : identity.tripNumber],
    ["Report", preset.name],
  ];
  const summaryCsv = [
    "Metric,Value",
    ...identityRows.map(([label, value]) => `${csvEscape(label)},${csvEscape(value)}`),
    ...moneyNoticeCsvRows(notices),
    ...tripReportMetrics(preset.key, summary).map(
      (metric) => `${csvEscape(metric.label)},${metricCsvCell(metric)}`
    ),
  ].join("\n");
  return `${summaryCsv}\n\n${rowsToCsv(resolveFields([...preset.fields]), [...rows])}`;
}
