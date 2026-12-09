"use client";

import { Badge } from "@/components/kit/badge";
import { DataTable, MoneyText, type ColumnDef } from "@/components/kit/data-table";
import { EmptyState } from "@/components/empty-state";
import { ShieldCheck } from "@/components/kit/icons";
import { formatDateUTC } from "@/lib/date-utils";
import { POLICY_STATE_LABELS, expiryPhrase, type PolicyState } from "@/lib/insurance/derive";
import { COVERAGE_KIND_LABELS, isCoverageKind } from "@/lib/insurance/vocabulary";
import { toCSVDecimal } from "@/lib/money";
import type { PolicyRow } from "@/lib/hooks/use-insurance";

export const STATE_VARIANT: Record<PolicyState, "neutral" | "success" | "warning" | "error" | "info"> = { active: "success", "expiring-soon": "warning", expired: "error", cancelled: "neutral", future: "info" };
export const kindLabel = (k: string) => (isCoverageKind(k) ? COVERAGE_KIND_LABELS[k] : k);
const right = { className: "text-right", cellClassName: "text-right" } as const;

const columns: ColumnDef<PolicyRow>[] = [
  { id: "kind", header: "Coverage", accessorFn: (r) => kindLabel(r.coverageKind), meta: { mobilePriority: 1, width: 170, export: (r) => kindLabel(r.coverageKind) }, cell: ({ row }) => <span className="font-medium text-foreground">{kindLabel(row.original.coverageKind)}</span> },
  { accessorKey: "insurerName", header: "Carrier", meta: { mobilePriority: 2, width: 180, export: (r) => r.insurerName } },
  { accessorKey: "policyNumber", header: "Policy #", meta: { width: 140, export: (r) => r.policyNumber }, cell: ({ row }) => <span className="tabular-nums">{row.original.policyNumber}</span> },
  { id: "limit", header: "Limit", accessorFn: (r) => r.limitCents, meta: { ...right, width: 130, export: (r) => toCSVDecimal(r.limitCents) }, cell: ({ row }) => <MoneyText cents={row.original.limitCents} /> },
  { id: "deductible", header: "Deductible", accessorFn: (r) => r.deductibleCents ?? -1, meta: { ...right, width: 120, export: (r) => (r.deductibleCents === null ? "" : toCSVDecimal(r.deductibleCents)) }, cell: ({ row }) => (row.original.deductibleCents === null ? <span className="text-muted-foreground">—</span> : <MoneyText cents={row.original.deductibleCents} />) },
  { id: "effective", header: "Effective", accessorFn: (r) => r.effectiveOn, meta: { width: 110, export: (r) => r.effectiveOn.slice(0, 10) }, cell: ({ row }) => <span className="tabular-nums">{formatDateUTC(row.original.effectiveOn)}</span> },
  { id: "expires", header: "Expires", accessorFn: (r) => r.expiresOn, meta: { mobilePriority: 3, width: 200, export: (r) => r.expiresOn.slice(0, 10) }, cell: ({ row }) => <span className="tabular-nums">{formatDateUTC(row.original.expiresOn)} <span className="text-xs text-muted-foreground">· {expiryPhrase(row.original.status)}</span></span> },
  { id: "state", header: "Status", accessorFn: (r) => r.status.state, meta: { width: 130, export: (r) => POLICY_STATE_LABELS[r.status.state] }, cell: ({ row }) => <Badge variant={STATE_VARIANT[row.original.status.state]}>{POLICY_STATE_LABELS[row.original.status.state]}</Badge> },
  { id: "holders", header: "Cert. holders", accessorFn: (r) => r.certificateHolders.length, meta: { ...right, width: 110, export: (r) => String(r.certificateHolders.length) }, cell: ({ row }) => <span className="tabular-nums">{row.original.certificateHolders.length || "—"}</span> },
];

export function InsuranceTable({ rows, onOpen }: { rows: PolicyRow[]; onOpen: (row: PolicyRow) => void }) {
  return (
    <DataTable
      columns={columns}
      data={rows}
      getRowId={(r) => r.id}
      onRowClick={onOpen}
      persistKey="safety-insurance"
      initialSort={[{ id: "expires", desc: false }]}
      emptyState={<EmptyState icon={ShieldCheck} title="No policies" description="Add the auto liability, cargo and physical damage policies the carrier holds." />}
    />
  );
}
