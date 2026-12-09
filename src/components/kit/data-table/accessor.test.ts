import { describe, expect, it } from "vitest";
import { buildValueGetter, columnId } from "./accessor";
import type { DataTableV2ColumnDef } from "./types";

interface Row {
  amount: number;
  status: string;
  load?: { loadNumber?: string };
}

describe("columnId", () => {
  it("prefers an explicit id over accessorKey", () => {
    const col: DataTableV2ColumnDef<Row> = { id: "custom", accessorKey: "amount" };
    expect(columnId(col)).toBe("custom");
  });
  it("falls back to accessorKey", () => {
    const col: DataTableV2ColumnDef<Row> = { accessorKey: "amount" };
    expect(columnId(col)).toBe("amount");
  });
  it("empty string when neither is present (e.g. a not-yet-configured action column)", () => {
    expect(columnId({} as DataTableV2ColumnDef<Row>)).toBe("");
  });
});

describe("buildValueGetter", () => {
  const columns: DataTableV2ColumnDef<Row>[] = [
    { accessorKey: "amount" },
    { id: "statusUpper", accessorFn: (row) => row.status.toUpperCase() },
  ];
  const getValue = buildValueGetter(columns);
  const row: Row = {
    amount: 4200,
    status: "failed",
    load: { loadNumber: "RC-42" },
  };

  it("reads accessorKey off the row", () => {
    expect(getValue(row, "amount")).toBe(4200);
  });
  it("reads a computed accessorFn", () => {
    expect(getValue(row, "statusUpper")).toBe("FAILED");
  });
  it("reads a dotted accessor path used by nested inspection rows", () => {
    const nested = buildValueGetter<Row>([
      { accessorKey: "load.loadNumber", id: "loadNumber" },
    ]);
    expect(nested(row, "loadNumber")).toBe("RC-42");
  });
  it("unknown column id -> undefined (never throws)", () => {
    expect(getValue(row, "nope")).toBeUndefined();
  });
  it("a column with neither accessorKey nor accessorFn -> undefined", () => {
    const cols: DataTableV2ColumnDef<Row>[] = [{ id: "actions" }];
    const g = buildValueGetter(cols);
    expect(g(row, "actions")).toBeUndefined();
  });
});
