"use client";

import { Badge } from "@/components/kit/badge";
import { DataTable, type ColumnDef } from "@/components/kit/data-table";
import { EmptyState } from "@/components/empty-state";
import { ClipboardText } from "@/components/kit/icons";
import { formatDateUTC } from "@/lib/date-utils";
import { DA_RESULT_LABELS, DA_SUBSTANCE_LABELS, DA_TEST_TYPE_LABELS, DA_VIOLATION_RESULTS, isDaResult, isDaSubstance, isDaTestType } from "@/lib/drug-alcohol/vocabulary";
import type { DaTestRow } from "@/lib/hooks/use-drug-alcohol";

export function resultBadge(result: string): { variant: "neutral" | "success" | "warning" | "error"; label: string } {
  if (!isDaResult(result)) return { variant: "neutral", label: result };
  if (DA_VIOLATION_RESULTS.includes(result)) return { variant: "error", label: DA_RESULT_LABELS[result] };
  if (result === "Pending") return { variant: "warning", label: DA_RESULT_LABELS[result] };
  if (result === "Cancelled") return { variant: "neutral", label: DA_RESULT_LABELS[result] };
  return { variant: "success", label: DA_RESULT_LABELS[result] };
}
const day = (v: string | null) => (v ? formatDateUTC(v) : "—");
const typeLabel = (t: string) => (isDaTestType(t) ? DA_TEST_TYPE_LABELS[t] : t);
const substanceLabel = (s: string) => (isDaSubstance(s) ? DA_SUBSTANCE_LABELS[s] : s);

const columns: ColumnDef<DaTestRow>[] = [
  { id: "orderedOn", header: "Ordered", accessorFn: (r) => r.orderedOn, meta: { mobilePriority: 2, width: 110, export: (r) => r.orderedOn.slice(0, 10) }, cell: ({ row }) => <span className="tabular-nums">{day(row.original.orderedOn)}</span> },
  { id: "driver", header: "Driver", accessorFn: (r) => r.driver.name, meta: { mobilePriority: 1, width: 170, export: (r) => r.driver.name }, cell: ({ row }) => <span className="font-medium text-foreground">{row.original.driver.name}</span> },
  { id: "type", header: "Type", accessorFn: (r) => r.testType, meta: { width: 150, export: (r) => typeLabel(r.testType) }, cell: ({ row }) => typeLabel(row.original.testType) },
  { id: "substance", header: "Panel", accessorFn: (r) => r.substance, meta: { width: 120, export: (r) => substanceLabel(r.substance) }, cell: ({ row }) => substanceLabel(row.original.substance) },
  {
    id: "result", header: "Result", accessorFn: (r) => r.result, meta: { mobilePriority: 3, width: 150, export: (r) => r.result },
    cell: ({ row }) => { const b = resultBadge(row.original.result); return <span className="flex items-center gap-1.5"><Badge variant={b.variant}>{b.label}</Badge>{row.original.voidedAt ? <Badge variant="neutral">Voided</Badge> : null}</span>; },
  },
  { id: "resultOn", header: "Result date", accessorFn: (r) => r.resultOn ?? "", meta: { width: 110, export: (r) => r.resultOn?.slice(0, 10) ?? "" }, cell: ({ row }) => <span className="tabular-nums">{day(row.original.resultOn)}</span> },
  { id: "ccf", header: "CCF #", accessorFn: (r) => r.ccfNumber ?? "", meta: { width: 130, export: (r) => r.ccfNumber ?? "" }, cell: ({ row }) => row.original.ccfNumber ?? <span className="text-muted-foreground">—</span> },
  { id: "accident", header: "Accident", accessorFn: (r) => r.accident?.accidentNumber ?? "", meta: { width: 120, export: (r) => r.accident?.accidentNumber ?? "" }, cell: ({ row }) => row.original.accident?.accidentNumber ?? <span className="text-muted-foreground">—</span> },
];

export function DaTestsTable({ rows, onOpen }: { rows: DaTestRow[]; onOpen: (row: DaTestRow) => void }) {
  return (
    <DataTable
      columns={columns}
      data={rows}
      getRowId={(r) => r.id}
      onRowClick={onOpen}
      persistKey="safety-da-tests"
      initialSort={[{ id: "orderedOn", desc: true }]}
      emptyState={<EmptyState icon={ClipboardText} title="No tests recorded" description="Record a pre-employment, random, post-accident or return-to-duty test." />}
    />
  );
}
