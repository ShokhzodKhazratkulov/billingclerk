"use client";

/**
 * Insurance policies that are expired or expiring soon (SAF-3; REF §8
 * BORROW 2 — the same alert in three places): mounted on the compliance
 * page's Expiring tab beside the documents and the maintenance rows; the
 * /safety/insurance strip counts the same rows from the same derivation.
 */
import Link from "next/link";
import { Badge } from "@/components/kit/badge";
import { Card } from "@/components/kit/card";
import { DataTable, type ColumnDef } from "@/components/kit/data-table";
import { QueryError, TableSkeleton } from "@/components/kit/query-state";
import { formatDateUTC } from "@/lib/date-utils";
import { POLICY_STATE_LABELS, expiryPhrase } from "@/lib/insurance/derive";
import { useInsuranceAttention, type PolicyRow } from "@/lib/hooks/use-insurance";
import { STATE_VARIANT, kindLabel } from "./insurance-table";

const columns: ColumnDef<PolicyRow>[] = [
  { id: "kind", header: "Coverage", accessorFn: (r) => kindLabel(r.coverageKind), meta: { mobilePriority: 1, width: 180, export: (r) => kindLabel(r.coverageKind) },
    cell: ({ row }) => <Link href="/safety/insurance" className="font-medium hover:underline">{kindLabel(row.original.coverageKind)}</Link> },
  { accessorKey: "insurerName", header: "Carrier", meta: { mobilePriority: 2, width: 180, export: (r) => r.insurerName } },
  { accessorKey: "policyNumber", header: "Policy #", meta: { width: 140, export: (r) => r.policyNumber } },
  { id: "expires", header: "Expires", accessorFn: (r) => r.expiresOn, meta: { width: 220, export: (r) => r.expiresOn.slice(0, 10) }, cell: ({ row }) => <span className="tabular-nums">{formatDateUTC(row.original.expiresOn)} · {expiryPhrase(row.original.status)}</span> },
  { id: "state", header: "Status", accessorFn: (r) => r.status.state, meta: { mobilePriority: 3, width: 130, export: (r) => POLICY_STATE_LABELS[r.status.state] }, cell: ({ row }) => <Badge variant={STATE_VARIANT[row.original.status.state]}>{POLICY_STATE_LABELS[row.original.status.state]}</Badge> },
];

export function InsuranceAttentionTable() {
  const query = useInsuranceAttention();
  if (query.isLoading) return <Card className="p-0 overflow-hidden"><TableSkeleton rows={2} cols={5} /></Card>;
  if (query.error) return <QueryError message={query.error.message} onRetry={() => void query.refetch()} />;
  const rows = query.data?.items ?? [];
  if (rows.length === 0) return <p className="text-sm text-muted-foreground">No policy is expired or due within {query.data?.leadDays ?? 30} days.</p>;
  return <Card className="p-0 overflow-hidden"><DataTable columns={columns} data={rows} getRowId={(r) => r.id} persistKey="compliance-insurance-attention" initialSort={[{ id: "expires", desc: false }]} /></Card>;
}
