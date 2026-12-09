import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import {
  BILLING_TABLE_COLUMN_WIDTHS,
  useBillingColumns,
} from "@/components/billing-columns";
import type { Load } from "@/lib/hooks/use-loads";

describe("Billing table fixed-layout geometry", () => {
  it("threads every measured content width into Ant's numeric colgroup", () => {
    function Probe() {
      const columns = useBillingColumns({
        generatingId: null,
        onOpenLoad: vi.fn(),
        handleStatusUpdate: vi.fn(),
        onEditDueDate: vi.fn(),
        handleNotesUpdate: vi.fn(),
        handleGenerateInvoice: vi.fn(),
      });
      return createElement(
        "div",
        null,
        columns.map((column) =>
          createElement("span", {
            key: column.id,
            "data-column": column.id,
            "data-width": column.meta?.width,
          })
        )
      );
    }

    const html = renderToStaticMarkup(createElement(Probe));

    for (const [column, width] of Object.entries(BILLING_TABLE_COLUMN_WIDTHS)) {
      expect(html).toContain(`data-column="${column}"`);
      expect(html).toContain(`data-width="${width}"`);
    }
    // The date is read-only in the ledger; its full editor lives in a dialog.
    expect(BILLING_TABLE_COLUMN_WIDTHS.due).toBeGreaterThanOrEqual(144);
    expect(BILLING_TABLE_COLUMN_WIDTHS.notes).toBeGreaterThanOrEqual(280);
  });
});

describe("Billing invoice-document gate", () => {
  it("disables the action and names the missing signed BOL on the control (C-18)", () => {
    function Probe() {
      const columns = useBillingColumns({
        generatingId: null,
        onOpenLoad: vi.fn(),
        handleStatusUpdate: vi.fn(),
        onEditDueDate: vi.fn(),
        handleNotesUpdate: vi.fn(),
        handleGenerateInvoice: vi.fn(),
      });
      const column = columns.find((candidate) => candidate.id === "billing");
      const render = column?.cell as ((context: unknown) => React.ReactNode) | undefined;
      const load = {
        id: "load1",
        loadNumber: "L-1",
        status: "Delivered",
        paymentMethod: "BILL",
        financials: { invoiceStatus: "Pending", invoiceNumber: null },
        invoiceDocs: { required: ["signed-bol"], present: [] },
      } as unknown as Load;
      return createElement("div", null, render?.({ row: { original: load } }));
    }

    const html = renderToStaticMarkup(createElement(Probe));
    expect(html).toContain("disabled");
    expect(html).toContain("Missing signed BOL");
    expect(html).toContain('title="Missing signed BOL"');
  });
});
