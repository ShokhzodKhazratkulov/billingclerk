"use client";

/**
 * Column-visibility chooser (parity item 3). antd ships no built-in
 * equivalent. Ant Popover is intentionally NOT used: its popup is always a
 * tooltip, which cannot legally contain interactive checkboxes. A compact,
 * named Modal gives the chooser a correct dialog role, focus trap, Escape
 * handling, and focus restoration.
 */
import * as React from "react";
import { Modal, Checkbox } from "antd";
import { Columns, CaretDown } from "@/components/kit/icons";
import { KitButton } from "@/components/kit/button";
import { columnId } from "./accessor";
import type { DataTableV2ColumnDef, VisibilityState } from "./types";

export interface ColumnChooserProps<T> {
  columns: DataTableV2ColumnDef<T>[];
  visibility: VisibilityState;
  onToggle: (id: string) => void;
}

function headerLabel<T>(col: DataTableV2ColumnDef<T>): string {
  if (typeof col.header === "string") return col.header;
  return col.meta?.label ?? columnId(col) ?? "";
}

export function ColumnChooser<T>({ columns, visibility, onToggle }: ColumnChooserProps<T>) {
  const hideable = columns.filter((c) => c.enableHiding !== false);
  const [open, setOpen] = React.useState(false);

  return (
    <>
      <KitButton
        type="button"
        size="sm"
        variant="outline"
        aria-label="Choose visible columns"
        aria-haspopup="dialog"
        aria-expanded={open}
        className="px-2.5 text-xs font-medium"
        onClick={() => setOpen(true)}
      >
        <Columns weight="bold" aria-hidden="true" />
        Columns
        <CaretDown aria-hidden="true" />
      </KitButton>
      <Modal
        open={open}
        onCancel={() => setOpen(false)}
        title="Choose visible columns"
        footer={null}
        width={320}
        destroyOnHidden
      >
        <div className="flex max-h-72 min-w-44 flex-col gap-0.5 overflow-auto py-1">
          {hideable.map((col) => {
            const id = columnId(col);
            const visible = visibility[id] !== false;
            return (
              <Checkbox
                key={id}
                checked={visible}
                onChange={() => onToggle(id)}
                className="!flex w-full cursor-pointer items-center rounded px-2 py-1.5 text-sm hover:bg-accent/50"
              >
                <span className="truncate">{headerLabel(col)}</span>
              </Checkbox>
            );
          })}
        </div>
      </Modal>
    </>
  );
}
