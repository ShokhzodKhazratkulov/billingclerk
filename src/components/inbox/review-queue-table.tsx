"use client";

import { useRef } from "react";
import { Table } from "antd";
import type { ColumnsType, TableRef } from "antd/es/table";
import { useAccessibleTableScrollRegion } from "@/components/kit/data-table/scroll-region";

/** A query refresh can replace the trigger node while an inspector is open. */
export function useReviewQueueFocus(fallbackSelector: string) {
  const lastId = useRef<string | null>(null);
  return {
    remember: (id: string) => { lastId.current = id; },
    restore: () => {
      // destroyOnHidden can bypass Ant's afterOpenChange. Run after the close
      // state commits and disables the focus trap, as the load inspector does.
      window.requestAnimationFrame(() => {
        const trigger = lastId.current ? document.querySelector<HTMLElement>(`button[data-review-id="${CSS.escape(lastId.current)}"]`) : null;
        (trigger ?? document.querySelector<HTMLElement>(fallbackSelector))?.focus({ preventScroll: true });
      });
    },
  };
}

/** Cursor queues retain server priority and pagination. The register adapter's
 * client slicing/sorting would hide fetched decisions or reorder the cursor. */
export function ReviewQueueTable<T extends { id: string }>({
  rows,
  columns,
  label,
}: {
  rows: T[];
  columns: ColumnsType<T>;
  label: string;
}) {
  const tableRef = useRef<TableRef>(null);
  useAccessibleTableScrollRegion(tableRef);
  const width = columns.reduce((sum, column) => sum + Number(column.width ?? 160), 0);

  return (
    <div data-slot="data-table" data-density="standard"><div data-slot="table-container" role="region" className="min-w-0 overflow-hidden rounded-xl border bg-card" aria-label={label}>
      <Table<T>
        ref={tableRef}
        rowKey="id"
        columns={columns}
        dataSource={rows}
        pagination={false}
        tableLayout="fixed"
        size="small"
        scroll={{ x: width, y: "min(60vh, 640px)" }}
      />
    </div></div>
  );
}
