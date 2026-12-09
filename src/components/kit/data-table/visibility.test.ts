import { describe, expect, it } from "vitest";
import { enforceRequiredColumns } from "./visibility";
import type { DataTableV2ColumnDef } from "./types";

type Row = { id: string; carrier: string; notes: string };

const columns: DataTableV2ColumnDef<Row>[] = [
  { accessorKey: "carrier", enableHiding: false },
  { accessorKey: "notes" },
];

describe("enforceRequiredColumns", () => {
  it("repairs stale persisted state for non-hideable primary actions", () => {
    expect(
      enforceRequiredColumns(columns, { carrier: false, notes: false }),
    ).toEqual({ notes: false });
  });

  it("preserves valid visibility state by reference", () => {
    const visibility = { notes: false };
    expect(enforceRequiredColumns(columns, visibility)).toBe(visibility);
  });
});
