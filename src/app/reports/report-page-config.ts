import { INVOICE_STATUSES } from "@/lib/invoice-status";
import {
  REPORT_FIELDS,
  resolveFields,
  type ReportFilters,
  type ReportRow,
  type SummaryGroup,
} from "@/lib/report-fields";

// These values are sent directly to the report endpoint's Prisma filters, so
// they must continue to match the stored status vocabulary exactly.
export const LOAD_STATUSES = ["Pending", "InTransit", "Delivered", "Cancelled"] as const;

export const DEFAULT_KEYS = [
  "loadNumber",
  "status",
  "broker",
  "driverName",
  "rate",
  "invoiceStatus",
  "deliveryDate",
];

export const ALL_KEYS = REPORT_FIELDS.map((field) => field.key);
export const NONE_DIM = "__none__";

export interface RunResponse {
  rows: ReportRow[];
  count: number;
  truncated: boolean;
  cap: number;
  /** Rows whose money failed validation server-side and is shown as unknown
   *  rather than guessed. Optional on the wire (an aggregate run carries none),
   *  but a blank money cell without its reason is exactly the silent zero this
   *  surface must never produce — render AND export it. */
  notices?: string[];
}

export interface SummaryResponse {
  groups: SummaryGroup[];
  dims: string[];
  truncatedGroups: boolean;
  scope: "directLoadsOnly";
}

export interface FilterState {
  createdFrom: string;
  createdTo: string;
  deliveredFrom: string;
  deliveredTo: string;
  status: string[];
  invoiceStatus: string[];
  driverId: string;
}

export const EMPTY_FILTERS: FilterState = {
  createdFrom: "",
  createdTo: "",
  deliveredFrom: "",
  deliveredTo: "",
  status: [],
  invoiceStatus: [],
  driverId: "",
};

/** Convert local form state into the endpoint contract without blank bounds. */
export function toWireFilters(filters: FilterState): ReportFilters {
  return {
    createdFrom: filters.createdFrom || undefined,
    createdTo: filters.createdTo || undefined,
    deliveredFrom: filters.deliveredFrom || undefined,
    deliveredTo: filters.deliveredTo || undefined,
    status: filters.status.length ? filters.status : undefined,
    invoiceStatus: filters.invoiceStatus.length ? filters.invoiceStatus : undefined,
    driverId: filters.driverId || undefined,
  };
}

/** The default field set stays out of the URL, independent of Set order. */
export function isDefaultFields(selected: Set<string>): boolean {
  if (selected.size !== DEFAULT_KEYS.length) return false;
  return DEFAULT_KEYS.every((key) => selected.has(key));
}

export function hasActiveReportFilters(filters: FilterState): boolean {
  return Boolean(
    filters.createdFrom ||
      filters.createdTo ||
      filters.deliveredFrom ||
      filters.deliveredTo ||
      filters.status.length ||
      filters.invoiceStatus.length ||
      filters.driverId,
  );
}

/** Safely decode the deep-linked filter JSON and drop stale driver IDs. */
export function decodeReportFilters(
  raw: string,
  drivers: readonly { id: string }[],
): FilterState | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;

  const value = parsed as Record<string, unknown>;
  const dateString = (input: unknown) =>
    typeof input === "string" && /^\d{4}-\d{2}-\d{2}$/.test(input) ? input : "";
  const stringArray = (input: unknown, allowed: readonly string[]) =>
    Array.isArray(input)
      ? input.filter(
          (item): item is string => typeof item === "string" && allowed.includes(item),
        )
      : [];

  let driverId = typeof value.driverId === "string" ? value.driverId : "";
  if (driverId && !drivers.some((driver) => driver.id === driverId)) driverId = "";

  const filters: FilterState = {
    createdFrom: dateString(value.createdFrom),
    createdTo: dateString(value.createdTo),
    deliveredFrom: dateString(value.deliveredFrom),
    deliveredTo: dateString(value.deliveredTo),
    status: stringArray(value.status, LOAD_STATUSES),
    invoiceStatus: stringArray(value.invoiceStatus, INVOICE_STATUSES),
    driverId,
  };

  return hasActiveReportFilters(filters) ? filters : null;
}

/** Keep field projection in registry order and reject stale deep-link keys. */
export function decodeFieldKeys(raw: string): Set<string> | null {
  const keys = resolveFields(raw.split(",").filter(Boolean)).map((field) => field.key);
  return keys.length ? new Set(keys) : null;
}
