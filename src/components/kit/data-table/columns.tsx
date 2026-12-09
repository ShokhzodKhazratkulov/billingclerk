"use client";

/**
 * DataTable v2 — translates `DataTableV2ColumnDef<T>` into antd's
 * `ColumnsType<T>`. antd's own sorter chrome is deliberately UNUSED (v2
 * pre-sorts `dataSource` in core.tsx via sort.ts) — this module draws v1's
 * own caret/priority-badge/aria-sort header instead, wired to the SAME
 * `SortingState` core.tsx already owns, so `sorter`/`sortOrder` never enter
 * the picture (avoids fighting antd's internal sort-order reconciliation
 * when the state shape must stay TanStack-compatible for persistence).
 *
 * antd Table laws honored here (parity item 13, ANTD-MIGRATION-PLAN §BD-9):
 * every column gets a numeric `width` (DEFAULT_COLUMN_WIDTH fallback) so
 * core.tsx's `scroll.x` is always a numeric SUM of visible widths, never
 * `'max-content'`.
 */
import * as React from "react";
import type { ColumnsType, ColumnType } from "antd/es/table";
import { Checkbox } from "antd";
import { CaretDown, CaretUp, ArrowsDownUp } from "@/components/kit/icons";
import { cn } from "@/lib/utils";
import { columnId } from "./accessor";
import { ariaSortFor, sortPriority } from "./sort";
import type { DataTableV2CellContext, DataTableV2ColumnDef, SortingState } from "./types";

/** Fallback column width (px) — matches the old table's typical cell width
 *  well enough that the harness's realistic dataset doesn't need every
 *  column annotated by hand. Columns that need more/less room set
 *  `meta.width`. */
export const DEFAULT_COLUMN_WIDTH = 160;
export const SELECT_COLUMN_ID = "__select__";
// px-4 on both sides (32px) + Ant's 16px checkbox needs more than 44px.
// Keeping the colgroup narrower than its real contents lets the checkbox bleed
// into the first data column under fixed table layout.
export const SELECT_COLUMN_WIDTH = 56;

function sortCaret(dir: "asc" | "desc" | "none") {
  if (dir === "asc") return <CaretUp className="ml-1 inline size-4 shrink-0" weight="bold" aria-hidden />;
  if (dir === "desc") return <CaretDown className="ml-1 inline size-4 shrink-0" weight="bold" aria-hidden />;
  return <ArrowsDownUp className="ml-1 inline size-4 shrink-0 text-muted-foreground" aria-hidden />;
}

function resolveHeader<T>(col: DataTableV2ColumnDef<T>): React.ReactNode {
  if (typeof col.header === "function") return col.header({ column: { id: columnId(col) } });
  return col.header ?? null;
}

export interface TranslateColumnsOptions<T> {
  sorting: SortingState;
  onToggleSort: (columnId: string, multi: boolean) => void;
  visibility: Record<string, boolean>;
  getValue: (row: T, id: string) => unknown;
}

/**
 * Pure-enough to unit test structurally (widths, ids, sortability), even
 * though it returns JSX for `title`/`render` (no jsdom needed to construct a
 * React element — only to mount one).
 */
export function translateColumns<T>(
  columns: DataTableV2ColumnDef<T>[],
  opts: TranslateColumnsOptions<T>
): ColumnsType<T> {
  const showPriorityBadges = opts.sorting.length > 1;

  return columns
    .filter((col) => opts.visibility[columnId(col)] !== false)
    .map((col): ColumnType<T> => {
      const id = columnId(col);
      // TanStack's default was sortable only when the column could produce a
      // value. Action-only columns (`id` + `cell`) have nothing meaningful to
      // compare and must not advertise a dead sort button.
      const sortable =
        col.enableSorting !== false &&
        (col.accessorKey !== undefined || col.accessorFn !== undefined);
      const width = col.meta?.width ?? DEFAULT_COLUMN_WIDTH;
      // antd Table law (parity item 13): a narrow action column with an
      // empty/icon-only visible header (v1's `header: ""` convention, e.g.
      // jobs' Retry column) still needs an accessible column name — falls
      // back to `meta.label` (the same field CSV export already uses for
      // this exact case) so a screen reader doesn't announce a nameless
      // header cell.
      const headerAriaLabel = col.header === "" ? col.meta?.label : undefined;

      const title = sortable ? (
        <button
          type="button"
          onClick={(e) => opts.onToggleSort(id, e.shiftKey)}
          className="-mx-1 flex min-h-8 min-w-0 w-full items-center gap-2 px-1 select-none text-left text-foreground transition-colors hover:text-primary"
        >
          <span className="min-w-0 truncate">{resolveHeader(col)}</span>
          {sortCaret(
            (() => {
              const found = opts.sorting.find((s) => s.id === id);
              return !found ? "none" : found.desc ? "desc" : "asc";
            })()
          )}
          {showPriorityBadges && sortPriority(opts.sorting, id) !== null && (
            <span className="ml-0.5 rounded bg-muted px-1 text-3xs tabular-nums text-muted-foreground">
              {sortPriority(opts.sorting, id)}
            </span>
          )}
        </button>
      ) : (
        resolveHeader(col)
      );

      return {
        key: id,
        dataIndex: id,
        title,
        width,
        fixed: col.meta?.fixed,
        onHeaderCell: () => ({
          "aria-sort": ariaSortFor(opts.sorting, id, sortable),
          "aria-label": headerAriaLabel,
          // Fixed-layout tables must contain their contents within the numeric
          // colgroup width. Without this boundary, long labels/controls visibly
          // paint over the neighboring column instead of scrolling with the table.
          className: cn("min-w-0 overflow-hidden px-4", col.meta?.className),
        }),
        onCell: () => ({
          className: cn("min-w-0 overflow-hidden px-4 py-3", col.meta?.cellClassName),
        }),
        render: (_value: unknown, record: T) => {
          if (col.cell) {
            return col.cell({
              row: { original: record },
              getValue: () => opts.getValue(record, id),
            });
          }
          const raw = opts.getValue(record, id);
          return raw == null ? "" : String(raw);
        },
      };
    });
}

/** Sum of visible column widths — the numeric `scroll.x` antd Table law
 *  requires (item 13). Includes the injected selection column when
 *  present, since it renders too. Generic in `T` (rather than fixed to
 *  `unknown`) so callers can pass a `ColumnsType<T>` directly — antd's
 *  `ColumnType<T>` is contravariant in `T` (e.g. `sorter`'s `CompareFn<T>`
 *  parameter), so a `ColumnsType<T>` is NOT assignable to `ColumnsType<unknown>`
 *  even though this function never reads a row value. */
export function sumColumnWidths<T>(cols: ColumnsType<T>): number {
  return cols.reduce((total, c) => total + (typeof c.width === "number" ? c.width : DEFAULT_COLUMN_WIDTH), 0);
}

export interface SelectionColumnOptions<T> {
  pageRowIds: string[];
  selectedIds: Set<string>;
  onToggleAll: (ids: string[], checked: boolean) => void;
  onToggleRow: (id: string, checked: boolean) => void;
  getRowId: (row: T) => string;
}

/**
 * Injected leading checkbox column — a LEAF column (not antd's own
 * `rowSelection` prop) so behavior matches v1 exactly: PAGE-scoped
 * select-all (not every row across pages, which would be a bulk-mutation
 * footgun — v1's own documented reasoning), and `stopPropagation` on the
 * checkbox so a row's whole-row-click nav doesn't also fire.
 */
export function buildSelectionColumn<T>(opts: SelectionColumnOptions<T>): ColumnType<T> {
  const allChecked = opts.pageRowIds.length > 0 && opts.pageRowIds.every((id) => opts.selectedIds.has(id));
  const someChecked = !allChecked && opts.pageRowIds.some((id) => opts.selectedIds.has(id));
  return {
    key: SELECT_COLUMN_ID,
    dataIndex: SELECT_COLUMN_ID,
    width: SELECT_COLUMN_WIDTH,
    title: (
      <Checkbox
        aria-label="Select all rows on this page"
        checked={allChecked}
        indeterminate={someChecked}
        onChange={(e) => opts.onToggleAll(opts.pageRowIds, e.target.checked)}
      />
    ),
    onHeaderCell: () => ({ className: "min-w-0 overflow-hidden px-4" }),
    onCell: () => ({
      className: "min-w-0 overflow-hidden px-4 py-3",
      onClick: (e: React.MouseEvent) => e.stopPropagation(),
    }),
    render: (_value: unknown, record: T) => {
      const id = opts.getRowId(record);
      return (
        <Checkbox
        aria-label={`Select row ${id}`}
          checked={opts.selectedIds.has(id)}
          onChange={(e) => opts.onToggleRow(id, e.target.checked)}
        />
      );
    },
  };
}

export type { DataTableV2CellContext };
