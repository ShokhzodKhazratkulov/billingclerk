/**
 * Seeded starter reports (P5 #29) — code-defined preset configs so the query
 * builder never starts blank. These are NOT DB rows (zero migrations): they
 * render as one-click chips beside the org's saved templates and apply through
 * the SAME resolver/auto-run path a saved template uses, so a preset can never
 * drift from what the builder supports.
 *
 * `build()` runs at CLICK time so relative date windows ("this week") are
 * always current, never frozen at page load.
 *
 * CLIENT-SAFE (C-8): imports only date-presets + report-fields types.
 */
import { computePreset } from "./date-presets";
import { BILLED_UNPAID_INVOICE_STATUSES } from "./invoice-status";
import type { ReportTemplateConfig } from "./report-template-apply";

export interface ReportPreset {
  key: string;
  name: string;
  /** What the report answers — the chip's tooltip. */
  description: string;
  build: () => ReportTemplateConfig;
}

// Field keys must exist in REPORT_FIELDS (unknown keys are dropped by the
// resolver — a stale key here degrades gracefully but the preset test pins
// every key against the registry so drift fails CI instead).
export const REPORT_PRESETS: readonly ReportPreset[] = [
  {
    key: "weekly-revenue",
    name: "Weekly revenue",
    description: "Gross, carrier pay, and net by broker for loads delivered this week.",
    build: () => {
      const week = computePreset("this-week");
      return {
        fields: ["loadNumber", "broker", "driverName", "rate", "deliveryDate", "invoiceStatus"],
        filters: { deliveredFrom: week.from, deliveredTo: week.to },
        groupBy: ["customer"],
      };
    },
  },
  {
    key: "driver-production",
    name: "Driver production",
    description: "Loads, gross, and carrier pay by driver for deliveries this month.",
    build: () => {
      const month = computePreset("this-month");
      return {
        fields: ["loadNumber", "driverName", "broker", "rate", "driverPay", "deliveryDate"],
        filters: { deliveredFrom: month.from, deliveredTo: month.to },
        groupBy: ["driver"],
      };
    },
  },
  {
    key: "monthly-revenue",
    name: "Monthly revenue",
    description: "Gross, carrier pay, and net by month, year to date.",
    build: () => {
      const ytd = computePreset("ytd");
      return {
        fields: ["loadNumber", "broker", "rate", "netProfit", "deliveryDate"],
        filters: { deliveredFrom: ytd.from, deliveredTo: ytd.to },
        groupBy: ["month"],
      };
    },
  },
  {
    key: "unpaid-invoices",
    name: "Unpaid invoices",
    description: "Every billed-but-unpaid load with its invoice #, due date, and broker.",
    build: () => ({
      // Row-level (no groupBy): the AR working list, oldest exposure visible.
      // Statuses come from the canonical billed-unpaid set (gatekeep F10) so a
      // vocab change there flows through instead of stranding a stale copy.
      fields: [
        "loadNumber", "broker", "driverName", "rate",
        "invoiceStatus", "invoiceNumber", "dueDate", "deliveryDate",
      ],
      filters: { invoiceStatus: [...BILLED_UNPAID_INVOICE_STATUSES] },
    }),
  },
];
