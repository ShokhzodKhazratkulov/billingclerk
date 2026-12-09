/**
 * Starter presets (#29) are code-defined configs — these tests pin every preset
 * against the LIVE field registry / dim whitelist / invoice-status vocab, so a
 * registry rename fails CI here instead of silently degrading a preset chip.
 */
import { describe, expect, it } from "vitest";
import { REPORT_PRESETS } from "./report-presets";
import { resolveFields, SUMMARY_DIMS } from "./report-fields";
import { INVOICE_STATUSES } from "./invoice-status";

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

describe("REPORT_PRESETS", () => {
  it("has unique keys and names", () => {
    const keys = REPORT_PRESETS.map((p) => p.key);
    const names = REPORT_PRESETS.map((p) => p.name);
    expect(new Set(keys).size).toBe(keys.length);
    expect(new Set(names).size).toBe(names.length);
  });

  for (const preset of REPORT_PRESETS) {
    describe(preset.key, () => {
      const cfg = preset.build();

      it("every field key exists in the registry (nothing silently dropped)", () => {
        expect(resolveFields(cfg.fields).map((f) => f.key).sort()).toEqual([...cfg.fields].sort());
      });

      it("every groupBy dim is whitelisted", () => {
        for (const d of cfg.groupBy ?? []) {
          expect(SUMMARY_DIMS).toContain(d);
        }
      });

      it("date bounds are date-day strings and ordered", () => {
        const f = cfg.filters;
        for (const v of [f.createdFrom, f.createdTo, f.deliveredFrom, f.deliveredTo]) {
          if (v !== undefined) expect(v).toMatch(DAY_RE);
        }
        if (f.deliveredFrom && f.deliveredTo) {
          expect(f.deliveredFrom <= f.deliveredTo).toBe(true);
        }
      });

      it("invoice statuses come from the canonical vocab", () => {
        for (const s of cfg.filters.invoiceStatus ?? []) {
          expect(INVOICE_STATUSES).toContain(s);
        }
      });
    });
  }

  it("unpaid-invoices covers exactly the billed-unpaid set", () => {
    const cfg = REPORT_PRESETS.find((p) => p.key === "unpaid-invoices")!.build();
    expect(cfg.filters.invoiceStatus?.sort()).toEqual(["Invoiced", "Overdue", "Sent"]);
    expect(cfg.groupBy).toBeUndefined();
  });
});
