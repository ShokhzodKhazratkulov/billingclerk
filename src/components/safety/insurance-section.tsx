"use client";

/**
 * /safety/insurance (SAF-3): the policy register — strip, filters, list,
 * dialog. Write affordances are drawn for admin/accountant only (mirror);
 * every route re-checks (C-2). Every number on the strip is the server's
 * count from ONE derivation (read.ts) — nothing is re-summed here.
 */
import { useState } from "react";
import { PageHeader } from "@/components/kit/page-header";
import { Button } from "@/components/kit/button";
import { Card } from "@/components/kit/card";
import { Checkbox } from "@/components/kit/checkbox";
import { Plus } from "@/components/kit/icons";
import { KPISkeletonRow, QueryError, TableSkeleton } from "@/components/kit/query-state";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/kit/select";
import { StatCard } from "@/components/stat-card";
import { canManageInsurance } from "@/lib/insurance/permissions";
import { COVERAGE_KINDS, COVERAGE_KIND_LABELS } from "@/lib/insurance/vocabulary";
import { useMe } from "@/lib/hooks/use-me";
import { usePolicies, type PolicyRow } from "@/lib/hooks/use-insurance";
import { formatUSD } from "@/lib/money";
import { InsuranceTable } from "./insurance-table";
import { PolicyDialog } from "./policy-dialog";

export function InsuranceSection() {
  const { data: me } = useMe();
  const [coverageKind, setKind] = useState("");
  const [includeEnded, setIncludeEnded] = useState(false);
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<PolicyRow | null>(null);
  const query = usePolicies({ ...(coverageKind ? { coverageKind } : {}), includeEnded });
  const canManage = canManageInsurance(me?.role);
  const c = query.data?.counts;
  return (
    <div className="space-y-6">
      <PageHeader
        title="Insurance"
        description="Every policy the carrier holds: carrier, number, limits, term, and who has been issued a certificate. Expiring policies show here, on the compliance Expiring tab, and in alerts."
        actions={canManage ? <Button onClick={() => setCreating(true)}><Plus weight="bold" /> Add policy</Button> : null}
      />
      {query.isLoading ? <KPISkeletonRow count={4} className="2xl:grid-cols-4" /> : query.error ? <QueryError message={query.error.message} onRetry={() => void query.refetch()} /> : (
        <div className="grid grid-cols-2 gap-6 lg:grid-cols-4">
          <StatCard label="Active policies" value={String((c?.active ?? 0) + (c?.expiringSoon ?? 0))} />
          <StatCard label="Expiring soon" value={String(c?.expiringSoon ?? 0)} accent={c && c.expiringSoon > 0 ? "warning" : undefined} hint={`within ${query.data?.leadDays ?? 30} days`} />
          <StatCard label="Expired" value={String(c?.expired ?? 0)} accent={c && c.expired > 0 ? "danger" : undefined} />
          <StatCard label="Annual premium" value={formatUSD(c?.annualPremiumCents ?? 0)} hint="active policies with a premium entered" />
        </div>
      )}
      <div className="flex flex-wrap items-end gap-3">
        <Select value={coverageKind} onValueChange={setKind}>
          <SelectTrigger className="w-[220px]" aria-label="Coverage filter"><SelectValue placeholder="All coverage" /></SelectTrigger>
          <SelectContent><SelectItem value="">All coverage</SelectItem>{COVERAGE_KINDS.map((k) => <SelectItem key={k} value={k}>{COVERAGE_KIND_LABELS[k]}</SelectItem>)}</SelectContent>
        </Select>
        <Checkbox id="ins-include-ended" checked={includeEnded} onCheckedChange={(v) => setIncludeEnded(v === true)} className="text-sm text-muted-foreground">Show expired and cancelled</Checkbox>
      </div>
      {query.isLoading ? <Card className="p-0 overflow-hidden"><TableSkeleton rows={4} cols={9} /></Card> : query.data ? (
        <Card className="p-0 overflow-hidden"><InsuranceTable rows={query.data.items} onOpen={(r) => setEditing(r)} /></Card>
      ) : null}
      {creating ? <PolicyDialog existing={null} open onClose={() => setCreating(false)} /> : null}
      {editing ? <PolicyDialog existing={editing} open onClose={() => setEditing(null)} /> : null}
    </div>
  );
}
