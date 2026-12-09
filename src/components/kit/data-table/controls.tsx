"use client";

import * as React from "react";
import { Select as AntdSelect } from "antd";
import { KitButton } from "@/components/kit/button";
import { ALL_PAGE_SIZE } from "./pagination";

interface ControlsBarProps {
  firstRow: number;
  lastRow: number;
  totalRows: number;
  showPageSize: boolean;
  pageSizeOptions: number[];
  pageSize: number;
  paginationPageSize: number;
  onPageSizeChange: (n: number) => void;
  pageIndex: number;
  onPageIndexChange: (fn: (i: number) => number) => void;
  isMobile: boolean;
}

export function ControlsBar(props: ControlsBarProps) {
  const rowsLabelId = React.useId();
  const pageCountValue =
    props.paginationPageSize <= 0
      ? 1
      : Math.max(1, Math.ceil(props.totalRows / props.paginationPageSize));
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 border-t px-4 py-2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <p className="text-xs tabular-nums text-muted-foreground">
          {props.firstRow}–{props.lastRow} of {props.totalRows}
        </p>
        {props.showPageSize && (
          <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <span id={rowsLabelId}>Rows:</span>
            <AntdSelect
              aria-labelledby={rowsLabelId}
              size="small"
              value={props.pageSize}
              className="w-20"
              onChange={(v: number) => props.onPageSizeChange(v)}
              options={props.pageSizeOptions
                .filter((n) => !(props.isMobile && n >= ALL_PAGE_SIZE))
                .map((n) => ({ value: n, label: n >= ALL_PAGE_SIZE ? "All" : String(n) }))}
            />
          </div>
        )}

      </div>
      {pageCountValue > 1 && (
        <div className="flex gap-2">
          <KitButton size="sm" variant="outline" aria-label="Previous page" disabled={props.pageIndex === 0} onClick={() => props.onPageIndexChange((i) => Math.max(0, i - 1))}>
            Prev
          </KitButton>
          <KitButton
            size="sm"
            variant="outline"
            aria-label="Next page"
            disabled={props.pageIndex >= pageCountValue - 1}
            onClick={() => props.onPageIndexChange((i) => Math.min(pageCountValue - 1, i + 1))}
          >
            Next
          </KitButton>
        </div>
      )}
    </div>
  );
}
