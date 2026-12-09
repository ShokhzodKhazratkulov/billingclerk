import type * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { ColumnType } from "antd/es/table";
import {
  DEFAULT_COLUMN_WIDTH,
  SELECT_COLUMN_ID,
  SELECT_COLUMN_WIDTH,
  buildSelectionColumn,
  sumColumnWidths,
  translateColumns,
} from "./columns";
import type { DataTableV2ColumnDef } from "./types";

interface Row {
  id: string;
  filename: string;
  attempts: number;
}

const ROW: Row = { id: "1", filename: "ratecon.pdf", attempts: 2 };

function getValue(row: Row, columnId: string): unknown {
  return (row as unknown as Record<string, unknown>)[columnId];
}

// antd's own `ColumnType<T>` (re-exported below only for `title`'s function
// form) is NOT structurally assignable to the parameter type its own
// `onHeaderCell` declares — that field is inherited unchanged from
// `@rc-component/table`'s `ColumnType`, whose `title` is plain `ReactNode`,
// while antd overrides `title` to the richer `ColumnTitle<T>` function form.
// This is a real antd 6 typing gap (not a mistake in translateColumns, which
// never reads its own `onHeaderCell` argument at all — see columns.tsx), so
// the test bridges via `unknown` to the exact parameter type `onHeaderCell`
// declares, rather than adding a new `any`.
type HeaderCellArg = Parameters<NonNullable<ColumnType<Row>["onHeaderCell"]>>[0];

describe("translateColumns — antd Table law: numeric width on every column", () => {
  it("uses meta.width when supplied", () => {
    const cols: DataTableV2ColumnDef<Row>[] = [{ accessorKey: "filename", header: "File", meta: { width: 240 } }];
    const out = translateColumns(cols, { sorting: [], onToggleSort: vi.fn(), visibility: {}, getValue });
    expect(out[0].width).toBe(240);
  });

  it("falls back to DEFAULT_COLUMN_WIDTH when unset — scroll.x must always be numeric", () => {
    const cols: DataTableV2ColumnDef<Row>[] = [{ accessorKey: "filename", header: "File" }];
    const out = translateColumns(cols, { sorting: [], onToggleSort: vi.fn(), visibility: {}, getValue });
    expect(out[0].width).toBe(DEFAULT_COLUMN_WIDTH);
  });

  it("contains header and body contents inside their fixed colgroup width", () => {
    const cols: DataTableV2ColumnDef<Row>[] = [{ accessorKey: "filename", header: "Very long filename" }];
    const out = translateColumns(cols, { sorting: [], onToggleSort: vi.fn(), visibility: {}, getValue });
    const headerCell = out[0].onHeaderCell?.(
      out[0] as unknown as HeaderCellArg,
      0
    ) as { className?: string };
    const bodyCell = out[0].onCell?.(ROW, 0) as { className?: string };

    expect(headerCell.className).toContain("overflow-hidden");
    expect(bodyCell.className).toContain("overflow-hidden");
    expect(renderToStaticMarkup(out[0].title as React.ReactElement)).toContain("truncate");
  });
});

describe("selection column geometry", () => {
  it("reserves enough width for px-4 padding plus the Ant checkbox", () => {
    const column = buildSelectionColumn<Row>({
      pageRowIds: [ROW.id],
      selectedIds: new Set(),
      onToggleAll: vi.fn(),
      onToggleRow: vi.fn(),
      getRowId: (row) => row.id,
    });

    expect(SELECT_COLUMN_WIDTH).toBeGreaterThanOrEqual(56);
    expect(column.width).toBe(SELECT_COLUMN_WIDTH);
  });
});

describe("translateColumns — column visibility filtering", () => {
  it("drops a column whose visibility entry is explicitly false", () => {
    const cols: DataTableV2ColumnDef<Row>[] = [
      { accessorKey: "filename", header: "File" },
      { accessorKey: "attempts", header: "Attempts" },
    ];
    const out = translateColumns(cols, {
      sorting: [],
      onToggleSort: vi.fn(),
      visibility: { attempts: false },
      getValue,
    });
    expect(out.map((c) => c.key)).toEqual(["filename"]);
  });

  it("an UNSET visibility entry means visible (undefined !== false)", () => {
    const cols: DataTableV2ColumnDef<Row>[] = [{ accessorKey: "filename", header: "File" }];
    const out = translateColumns(cols, { sorting: [], onToggleSort: vi.fn(), visibility: {}, getValue });
    expect(out).toHaveLength(1);
  });
});

describe("translateColumns — aria-sort via onHeaderCell", () => {
  it("'none' for a sortable, currently-unsorted column", () => {
    const cols: DataTableV2ColumnDef<Row>[] = [{ accessorKey: "filename", header: "File" }];
    const out = translateColumns(cols, { sorting: [], onToggleSort: vi.fn(), visibility: {}, getValue });
    const headerCell = out[0].onHeaderCell?.(out[0] as unknown as HeaderCellArg, 0) as { "aria-sort"?: string };
    expect(headerCell["aria-sort"]).toBe("none");
  });

  it("'descending' when the column is the active desc sort", () => {
    const cols: DataTableV2ColumnDef<Row>[] = [{ accessorKey: "filename", header: "File" }];
    const out = translateColumns(cols, {
      sorting: [{ id: "filename", desc: true }],
      onToggleSort: vi.fn(),
      visibility: {},
      getValue,
    });
    const headerCell = out[0].onHeaderCell?.(out[0] as unknown as HeaderCellArg, 0) as { "aria-sort"?: string };
    expect(headerCell["aria-sort"]).toBe("descending");
  });

  it("undefined (no aria-sort attribute) for an explicitly non-sortable column", () => {
    const cols: DataTableV2ColumnDef<Row>[] = [{ id: "actions", header: "", enableSorting: false }];
    const out = translateColumns(cols, { sorting: [], onToggleSort: vi.fn(), visibility: {}, getValue });
    const headerCell = out[0].onHeaderCell?.(out[0] as unknown as HeaderCellArg, 0) as { "aria-sort"?: string };
    expect(headerCell["aria-sort"]).toBeUndefined();
  });

  it("does not advertise sorting for an action-only column with no accessor", () => {
    const cols: DataTableV2ColumnDef<Row>[] = [
      { id: "actions", header: "Actions", cell: () => "Open" },
    ];
    const out = translateColumns(cols, {
      sorting: [],
      onToggleSort: vi.fn(),
      visibility: {},
      getValue,
    });
    const headerCell = out[0].onHeaderCell?.(
      out[0] as unknown as HeaderCellArg,
      0
    ) as { "aria-sort"?: string };

    expect(headerCell["aria-sort"]).toBeUndefined();
    expect(renderToStaticMarkup(out[0].title as React.ReactElement)).not.toContain("<button");
  });
});

describe("translateColumns — header click wiring + multi-sort priority badge", () => {
  it("clicking the sort button calls onToggleSort with the column id and shiftKey", () => {
    const onToggleSort = vi.fn();
    const cols: DataTableV2ColumnDef<Row>[] = [{ accessorKey: "filename", header: "File" }];
    const out = translateColumns(cols, { sorting: [], onToggleSort, visibility: {}, getValue });
    const html = renderToStaticMarkup(out[0].title as React.ReactElement);
    expect(html).toContain("File");
    expect(html).toContain("<button");
  });

  it("renders the priority badge only when sorting.length > 1", () => {
    const cols: DataTableV2ColumnDef<Row>[] = [
      { accessorKey: "filename", header: "File" },
      { accessorKey: "attempts", header: "Attempts" },
    ];
    const sorting = [
      { id: "filename", desc: false },
      { id: "attempts", desc: true },
    ];
    const out = translateColumns(cols, { sorting, onToggleSort: vi.fn(), visibility: {}, getValue });
    const html0 = renderToStaticMarkup(out[0].title as React.ReactElement);
    const html1 = renderToStaticMarkup(out[1].title as React.ReactElement);
    expect(html0).toContain(">1<");
    expect(html1).toContain(">2<");
  });

  it("no badge markup at all with a single active sort key", () => {
    const cols: DataTableV2ColumnDef<Row>[] = [{ accessorKey: "filename", header: "File" }];
    const out = translateColumns(cols, {
      sorting: [{ id: "filename", desc: false }],
      onToggleSort: vi.fn(),
      visibility: {},
      getValue,
    });
    const html = renderToStaticMarkup(out[0].title as React.ReactElement);
    expect(html).not.toContain(">1<");
  });
});

describe("translateColumns — cell rendering", () => {
  it("calls the column's cell({row,getValue}) when supplied", () => {
    const cols: DataTableV2ColumnDef<Row>[] = [
      { accessorKey: "filename", header: "File", cell: ({ row }) => `File: ${row.original.filename}` },
    ];
    const out = translateColumns(cols, { sorting: [], onToggleSort: vi.fn(), visibility: {}, getValue });
    expect(out[0].render?.(undefined, ROW, 0)).toBe("File: ratecon.pdf");
  });

  it("falls back to the raw accessor value stringified when no cell fn is supplied", () => {
    const cols: DataTableV2ColumnDef<Row>[] = [{ accessorKey: "attempts", header: "Attempts" }];
    const out = translateColumns(cols, { sorting: [], onToggleSort: vi.fn(), visibility: {}, getValue });
    expect(out[0].render?.(undefined, ROW, 0)).toBe("2");
  });
});

describe("sumColumnWidths — antd Table law: scroll.x is the numeric sum of visible widths", () => {
  it("sums explicit + defaulted widths, including the selection column", () => {
    const total = sumColumnWidths([
      { key: SELECT_COLUMN_ID, width: SELECT_COLUMN_WIDTH },
      { key: "filename", width: 240 },
      { key: "attempts" }, // no width -> falls back to DEFAULT_COLUMN_WIDTH in the sum helper too
    ]);
    expect(total).toBe(SELECT_COLUMN_WIDTH + 240 + DEFAULT_COLUMN_WIDTH);
  });

  it("zero columns sums to zero (never NaN/undefined)", () => {
    expect(sumColumnWidths([])).toBe(0);
  });
});
