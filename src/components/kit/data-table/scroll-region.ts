"use client";

import * as React from "react";
import type { TableRef } from "antd/es/table";

export const DATA_TABLE_SCROLL_REGION_LABEL = "Scrollable data table";

/**
 * Ant 6.5.3 puts horizontal overflow on an internal `.ant-table-body` div
 * (or the virtual-list holder), but exposes no prop for attributes on that
 * element (`node_modules/@rc-component/table/es/Table.js`). Reach it through
 * Ant's public TableRef so keyboard users can focus and scroll the region.
 */
export function useAccessibleTableScrollRegion(
  tableRef: React.RefObject<TableRef | null>
): void {
  React.useEffect(() => {
    const tableRoot = tableRef.current?.nativeElement;
    if (!tableRoot) return;

    const regions = tableRoot.querySelectorAll<HTMLElement>(
      ".ant-table-body, .ant-table-tbody-virtual-holder"
    );
    const priorAttributes = [...regions].map((region) => ({
      region,
      role: region.getAttribute("role"),
      tabIndex: region.getAttribute("tabindex"),
      label: region.getAttribute("aria-label"),
    }));

    for (const region of regions) {
      region.setAttribute("role", "region");
      region.setAttribute("tabindex", "0");
      region.setAttribute("aria-label", DATA_TABLE_SCROLL_REGION_LABEL);
    }

    return () => {
      for (const { region, role, tabIndex, label } of priorAttributes) {
        restoreAttribute(region, "role", role);
        restoreAttribute(region, "tabindex", tabIndex);
        restoreAttribute(region, "aria-label", label);
      }
    };
  });
}

function restoreAttribute(
  element: HTMLElement,
  name: string,
  value: string | null
): void {
  if (value === null) element.removeAttribute(name);
  else element.setAttribute(name, value);
}
