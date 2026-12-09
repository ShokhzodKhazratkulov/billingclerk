import { describe, expect, it } from "vitest";
import { applyGlobalFilter } from "./filter";

interface Row {
  id: string;
  filename: string;
  status: string;
  lastError: string | null;
}

const ROWS: Row[] = [
  { id: "1", filename: "ratecon-alpha.pdf", status: "Failed", lastError: "OCR timeout" },
  { id: "2", filename: "bol-beta.pdf", status: "Done", lastError: null },
  { id: "3", filename: "invoice.pdf", status: "Pending", lastError: null },
];

function getValue(row: Row, columnId: string): unknown {
  return (row as unknown as Record<string, unknown>)[columnId];
}

const COLUMN_IDS = ["filename", "status", "lastError"];

describe("applyGlobalFilter", () => {
  it("empty query returns every row unchanged", () => {
    expect(applyGlobalFilter(ROWS, COLUMN_IDS, getValue, "")).toEqual(ROWS);
    expect(applyGlobalFilter(ROWS, COLUMN_IDS, getValue, "   ")).toEqual(ROWS);
  });

  it("case-insensitive substring match on a VISIBLE-looking column", () => {
    const out = applyGlobalFilter(ROWS, COLUMN_IDS, getValue, "BETA");
    expect(out.map((r) => r.id)).toEqual(["2"]);
  });

  it("matches against a column even when it is hidden (v1's row.getAllCells() scanned ALL leaf cells)", () => {
    // "lastError" would be hidden in a real consumer's columnVisibility, but
    // the column ID list passed in is still every column — same as v1.
    const out = applyGlobalFilter(ROWS, COLUMN_IDS, getValue, "timeout");
    expect(out.map((r) => r.id)).toEqual(["1"]);
  });

  it("null cell values never crash (String(null) is skipped, not 'null')", () => {
    expect(() => applyGlobalFilter(ROWS, COLUMN_IDS, getValue, "null")).not.toThrow();
    expect(applyGlobalFilter(ROWS, COLUMN_IDS, getValue, "null")).toEqual([]);
  });

  it("no match across any column -> empty result", () => {
    expect(applyGlobalFilter(ROWS, COLUMN_IDS, getValue, "zzz-no-match")).toEqual([]);
  });
});
