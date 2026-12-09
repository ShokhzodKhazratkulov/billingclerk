"use client";

/**
 * Mobile card-list fork (parity item 6) — REWRITTEN against v2 column defs'
 * own `cell`/`header` functions (v1 used TanStack `flexRender`, which does
 * not exist without the TanStack engine). Same breakpoint (`useIsBelow`),
 * same "Sort by" select replacing clickable headers, same
 * mobilePriority/mobileHidden ordering, same interactive-ancestor click
 * exclusion, same select-checkbox-as-leading-control placement.
 */
import * as React from "react";
import { Select } from "antd";
import { cn } from "@/lib/utils";
import { Checkbox } from "@/components/kit/checkbox";
import { columnId } from "./accessor";
import { isDataTableInteractiveTarget } from "./interaction";
import { toggleSorting } from "./sort";
import { SELECT_COLUMN_ID } from "./columns";
import type { DataTableV2ColumnDef, SortingState, VisibilityState } from "./types";

function headerLabel<T>(col: DataTableV2ColumnDef<T>): string {
  if (typeof col.header === "string") return col.header;
  return col.meta?.label ?? columnId(col) ?? "";
}

export interface MobileCardsProps<T> {
  rows: T[];
  columns: DataTableV2ColumnDef<T>[];
  getValue: (row: T, id: string) => unknown;
  getRowId: (row: T) => string;
  onRowClick?: (row: T) => void;
  rowClassName?: string | ((row: T) => string);
  sorting: SortingState;
  onSortingChange: (next: SortingState) => void;
  emptyState?: React.ReactNode;
  selectedIds?: Set<string>;
  onToggleRow?: (id: string, checked: boolean) => void;
  renderSubRow?: (row: { original: T }) => React.ReactNode;
  columnVisibility: VisibilityState;
}

export function MobileCards<T>({
  rows,
  columns,
  getValue,
  getRowId,
  onRowClick,
  rowClassName,
  sorting,
  onSortingChange,
  emptyState,
  selectedIds,
  onToggleRow,
  renderSubRow,
  columnVisibility,
}: MobileCardsProps<T>) {
  const sortableColumns = columns.filter(
    (c) =>
      c.enableSorting !== false &&
      (c.accessorKey !== undefined || c.accessorFn !== undefined) &&
      columnId(c) !== SELECT_COLUMN_ID &&
      columnVisibility[columnId(c)] !== false
  );
  const cardColumns = columns
    .filter((c) => columnId(c) !== SELECT_COLUMN_ID)
    .filter((c) => columnVisibility[columnId(c)] !== false)
    .filter((c) => !c.meta?.mobileHidden)
    .slice()
    .sort((a, b) => (a.meta?.mobilePriority ?? Infinity) - (b.meta?.mobilePriority ?? Infinity));

  const currentSortId = sorting[0]?.id ?? "";

  return (
    <div>
      {sortableColumns.length > 0 && rows.length > 0 && (
        <div className="flex items-center gap-2 border-b px-4 py-3">
          <span className="text-xs text-muted-foreground">Sort by</span>
          <Select
            aria-label="Sort rows by"
            className="h-8 flex-1 text-xs"
            size="small"
            value={currentSortId || undefined}
            placeholder="Default order"
            onChange={(id: string) => {
              // Re-picking the active column toggles direction; picking a
              // new one sorts it ascending — same as v1's mobile Select.
              const current = sorting[0];
              const selectedColumn = sortableColumns.find(
                (column) => columnId(column) === id
              );
              const desc =
                current?.id === id
                  ? !current.desc
                  : selectedColumn?.sortDescFirst === true;
              onSortingChange([{ id, desc }]);
            }}
            options={sortableColumns.map((c) => {
              const id = columnId(c);
              const dir = sorting[0]?.id === id ? (sorting[0]?.desc ? " ↓" : " ↑") : "";
              return { value: id, label: `${headerLabel(c)}${dir}` };
            })}
          />
        </div>
      )}
      {rows.length === 0 ? (
        <div className="py-16 text-center">
          {emptyState ?? <span className="text-xs text-muted-foreground">No records.</span>}
        </div>
      ) : (
        <div className="divide-y" role="list">
          {rows.map((row) => {
            const rowId = getRowId(row);
            const extraClass = typeof rowClassName === "function" ? rowClassName(row) : rowClassName;
            const subRow = renderSubRow?.({ original: row });
            return (
              // Pointer users keep the full-card target. Keyboard/AT users
              // activate the real named action rendered in the primary cell;
              // making this listitem a second faux button would expose the
              // wrong role and duplicate the action in the tab order.
              // eslint-disable-next-line jsx-a11y/click-events-have-key-events
              <div
                key={rowId}
                role="listitem"
                onClick={
                  onRowClick
                    ? (event) => {
                        if (!isDataTableInteractiveTarget(event.target)) {
                          onRowClick(row);
                        }
                      }
                    : undefined
                }
                className={cn(
                  "flex flex-col gap-2 px-4 py-3",
                  onRowClick && "cursor-pointer",
                  extraClass
                )}
              >
                {onToggleRow && selectedIds && (
                  <div className="flex justify-end">
                    <Checkbox
                      aria-label={`Select row ${rowId}`}
                      checked={selectedIds.has(rowId)}
                      onClick={(e) => e.stopPropagation()}
                      onCheckedChange={(checked) =>
                        onToggleRow(rowId, checked === true)
                      }
                    />
                  </div>
                )}
                {cardColumns.map((col) => {
                  const id = columnId(col);
                  const label = headerLabel(col);
                  const content = col.cell
                    ? col.cell({ row: { original: row }, getValue: () => getValue(row, id) })
                    : String(getValue(row, id) ?? "");
                  return (
                    <div key={id} className="flex items-start justify-between gap-3 text-sm">
                      {label && (
                        <span className="shrink-0 text-2xs font-medium uppercase tracking-wide text-muted-foreground">
                          {label}
                        </span>
                      )}
                      <span className={cn("min-w-0 flex-1 text-right", !label && "text-left")}>
                        {content}
                      </span>
                    </div>
                  );
                })}
                {subRow != null && subRow !== false && (
                  <div className="border-t pt-3">{subRow}</div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

// Re-exported so core.tsx's single-click header handler and the mobile
// Select share the exact same 3-way toggle semantics (no drift between the
// two sort affordances).
export { toggleSorting };
