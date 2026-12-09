"use client";

/**
 * The priced lines of a work order (FLT-2′; REF §8 BORROW 3's "work-order-
 * as-invoice-builder"). Quantities are typed as decimals and sent as integer
 * HUNDREDTHS; prices are typed as dollars and sent as integer cents through
 * money.ts (toCentsStrict — garbage is refused at the edge, never `|| 0`,
 * C-5). Each line's cents and the total render through derive.ts as a
 * MIRROR of what the server stored; the stored totalCents is what the
 * header shows (C-2).
 */
import { useState } from "react";
import { Select as AntdSelect } from "antd";
import { Badge } from "@/components/kit/badge";
import { Button } from "@/components/kit/button";
import { DataTable, type ColumnDef } from "@/components/kit/data-table";
import { Input } from "@/components/kit/input";
import { Trash } from "@/components/kit/icons";
import { toast } from "@/components/kit/toast";
import { MoneyError, formatUSD, toCentsStrict } from "@/lib/money";
import { useAddWorkOrderLine, useRemoveWorkOrderLine, type WorkOrderLineWire } from "@/lib/hooks/use-work-orders";
import { SERVICE_CATALOG, serviceLabel } from "@/lib/maintenance/service-catalog";
import { workOrderRefusalMessage } from "@/lib/maintenance/refusal-message";
import { workOrderLineCreateSchema } from "@/lib/maintenance/validation";
import { lineTotalLabel, quantityLabel } from "@/lib/maintenance/view";
import { WORK_ORDER_LINE_KINDS, type WorkOrderLineKind } from "@/lib/maintenance/vocabulary";

const LABEL = "text-2xs font-medium text-muted-foreground uppercase tracking-wide";

/** "1.5" → 150; refuses more than two decimals or a non-number. */
export function quantityToHundredths(value: string): number | null {
  const trimmed = value.trim();
  if (!/^\d+(\.\d{1,2})?$/.test(trimmed)) return null;
  const [whole, frac = ""] = trimmed.split(".");
  return Number(whole) * 100 + Number((frac + "00").slice(0, 2));
}

function LineRow({ line, mutable, onRemove }: { line: WorkOrderLineWire; mutable: boolean; onRemove: (id: string) => void }) {
  void line; void mutable; void onRemove;
  return null;
}
void LineRow;

export function WorkOrderLinesEditor({ workOrderId, lines, mutable }: { workOrderId: string; lines: WorkOrderLineWire[]; mutable: boolean }) {
  const [kind, setKind] = useState<WorkOrderLineKind>("Part");
  const [serviceKey, setServiceKey] = useState<string | undefined>(undefined);
  const [description, setDescription] = useState("");
  const [quantity, setQuantity] = useState("1");
  const [price, setPrice] = useState("");
  const [error, setError] = useState<string | null>(null);
  const add = useAddWorkOrderLine(workOrderId, {
    onSuccess: () => { setDescription(""); setQuantity("1"); setPrice(""); setError(null); },
    onError: (e) => setError(workOrderRefusalMessage(e)),
  });
  const remove = useRemoveWorkOrderLine(workOrderId, { onError: (e) => toast.error(workOrderRefusalMessage(e)) });

  const submit = () => {
    setError(null);
    const quantityHundredths = quantityToHundredths(quantity);
    if (quantityHundredths === null) { setError("Quantity must be a number with up to two decimals."); return; }
    let unitCents = 0;
    try {
      unitCents = price.trim() === "" || price.trim() === "0" ? 0 : toCentsStrict(price);
    } catch (e) {
      setError(e instanceof MoneyError ? "Enter the unit price in dollars, e.g. 125.00" : String(e));
      return;
    }
    const parsed = workOrderLineCreateSchema.safeParse({ kind, serviceKey: serviceKey ?? null, description: description.trim(), quantityHundredths, unitCents });
    if (!parsed.success) { setError(parsed.error.issues[0]?.message ?? "Check the line."); return; }
    add.mutate(parsed.data);
  };

  const columns: ColumnDef<WorkOrderLineWire>[] = [
    { accessorKey: "kind", header: "Kind", meta: { width: 80, export: (r) => r.kind }, cell: ({ row }) => <Badge variant="neutral">{row.original.kind}</Badge> },
    {
      accessorKey: "description", header: "Description", meta: { mobilePriority: 1, width: 240, export: (r) => r.description },
      cell: ({ row }) => (
        <span className="flex flex-col">
          <span>{row.original.description}</span>
          {row.original.serviceKey ? <span className="text-xs text-muted-foreground">{serviceLabel(row.original.serviceKey)}</span> : null}
        </span>
      ),
    },
    { id: "qty", header: "Qty", accessorFn: (r) => r.quantityHundredths, meta: { width: 80, className: "text-right", cellClassName: "text-right", export: (r) => quantityLabel(r) }, cell: ({ row }) => <span className="tabular-nums">{quantityLabel(row.original)}</span> },
    { accessorKey: "unitCents", header: "Unit", meta: { width: 100, className: "text-right", cellClassName: "text-right", export: (r) => formatUSD(r.unitCents) }, cell: ({ row }) => <span className="tabular-nums">{formatUSD(row.original.unitCents)}</span> },
    { id: "total", header: "Line", accessorFn: (r) => r.quantityHundredths * r.unitCents, meta: { mobilePriority: 2, width: 110, className: "text-right", cellClassName: "text-right", export: (r) => lineTotalLabel(r) }, cell: ({ row }) => <span className="tabular-nums font-medium">{lineTotalLabel(row.original)}</span> },
    ...(mutable ? [{
      id: "remove", header: "", meta: { width: 56 },
      cell: ({ row }) => (
        <Button variant="ghost" size="icon-xs" aria-label="Remove line" onClick={(e) => { e.stopPropagation(); remove.mutate(row.original.id); }} disabled={remove.isPending}>
          <Trash />
        </Button>
      ),
    } satisfies ColumnDef<WorkOrderLineWire>] : []),
  ];

  const serviceOptions = SERVICE_CATALOG.map((group) => ({
    label: group.label,
    options: group.services.filter((s) => !s.retired).map((s) => ({ value: s.key, label: s.label })),
  }));

  return (
    <div className="space-y-3">
      <DataTable
        columns={columns}
        data={lines}
        getRowId={(row) => row.id}
        persistKey="work-order-lines"
        emptyState={<p className="p-4 text-sm text-muted-foreground">No lines yet{mutable ? " — add parts, labor and fees below." : "."}</p>}
      />
      {mutable ? (
        <div className="rounded-md border border-border p-3 space-y-3">
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            <div className="flex flex-col gap-1">
              <span className={LABEL}>Kind</span>
              <AntdSelect value={kind} onChange={(v) => setKind(v)} className="h-9" options={WORK_ORDER_LINE_KINDS.map((k) => ({ value: k, label: k }))} aria-label="Line kind" />
            </div>
            <div className="flex flex-col gap-1 md:col-span-3">
              <span className={LABEL}>Service</span>
              <AntdSelect
                value={serviceKey}
                onChange={(v) => { setServiceKey(v); if (v && !description.trim()) setDescription(serviceLabel(v).split(" · ")[1] ?? ""); }}
                allowClear
                showSearch
                optionFilterProp="label"
                placeholder="Pick from the catalog (optional)"
                className="h-9"
                options={serviceOptions}
                aria-label="Service"
              />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-6">
            <div className="flex flex-col gap-1 md:col-span-3">
              <label htmlFor="wo-line-desc" className={LABEL}>Description</label>
              <Input id="wo-line-desc" value={description} onChange={(e) => setDescription(e.target.value)} placeholder="What was done / the part" />
            </div>
            <div className="flex flex-col gap-1">
              <label htmlFor="wo-line-qty" className={LABEL}>{kind === "Labor" ? "Hours" : "Qty"}</label>
              <Input id="wo-line-qty" value={quantity} onChange={(e) => setQuantity(e.target.value)} inputMode="decimal" />
            </div>
            <div className="flex flex-col gap-1">
              <label htmlFor="wo-line-price" className={LABEL}>Unit price ($)</label>
              <Input id="wo-line-price" value={price} onChange={(e) => setPrice(e.target.value)} inputMode="decimal" placeholder="0.00" />
            </div>
            <div className="flex items-end">
              <Button onClick={submit} isLoading={add.isPending} className="w-full">Add line</Button>
            </div>
          </div>
          {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
        </div>
      ) : null}
    </div>
  );
}
