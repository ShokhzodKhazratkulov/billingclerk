"use client";

/**
 * The KPI strips for the register pages (Wave D; REF §8 BORROW 7). Each
 * tile is one number from one server reader (register-summaries.ts) — the
 * strip never sums or derives; it only places. Billing's strip is the one
 * exception in spirit: it renders dashboard-metrics.ts's pure functions over
 * the loads the page already holds, which are the aging bar's own authority.
 */
import { StatCard } from "@/components/stat-card";
import { KPISkeletonRow } from "@/components/kit/query-state";
import { arAging, billingPipeline, outstandingAR, type LoadLike } from "@/lib/dashboard-metrics";
import { useAccidentsSummary, useClaimsSummary, useComplianceSummary, useRoadsideSummary } from "@/lib/hooks/use-register-summaries";
import { formatUSD } from "@/lib/money";

const n = (v: number | undefined, err: boolean) => (err || v === undefined ? "—" : String(v));

export function ClaimsKpiStrip() {
  const { data, isLoading, isError } = useClaimsSummary();
  if (isLoading) return <KPISkeletonRow count={4} className="2xl:grid-cols-4" />;
  return (
    <div className="grid grid-cols-2 gap-6 lg:grid-cols-4">
      <StatCard label="Open claims" value={n(data ? data.open + data.submitted : undefined, isError)} hint={data ? `${data.open} open · ${data.submitted} submitted` : undefined} accent={data && data.open + data.submitted > 0 ? "warning" : undefined} />
      <StatCard label="Claimed, open" value={isError || !data ? "—" : formatUSD(data.claimedOpenCents)} />
      <StatCard label="Approved" value={n(data?.approved, isError)} hint={data ? formatUSD(data.approvedCents) : undefined} />
      <StatCard label="Closed, 90 days" value={n(data?.closedLast90, isError)} />
    </div>
  );
}

export function RoadsideKpiStrip() {
  const { data, isLoading, isError } = useRoadsideSummary();
  if (isLoading) return <KPISkeletonRow count={5} className="2xl:grid-cols-5" />;
  return (
    <div className="grid grid-cols-2 gap-6 md:grid-cols-3 2xl:grid-cols-5">
      <StatCard label="Inspections, 90 days" value={n(data?.inspectionsLast90, isError)} hint={data?.cleanRateLast90 !== null && data?.cleanRateLast90 !== undefined ? `${data.cleanRateLast90}% clean` : undefined} />
      <StatCard label="Out of service" value={n(data?.outOfServiceLast90, isError)} accent={data && data.outOfServiceLast90 > 0 ? "danger" : undefined} hint="last 90 days" />
      <StatCard label="Violations, 90 days" value={n(data?.violationsLast90, isError)} />
      <StatCard label="Awaiting correction" value={n(data?.openInspections, isError)} accent={data && data.openInspections > 0 ? "warning" : undefined} />
      <StatCard label="Fines, 12 months" value={isError || !data ? "—" : formatUSD(data.finesLast12MonthsCents)} />
    </div>
  );
}

export function AccidentsKpiStrip() {
  const { data, isLoading, isError } = useAccidentsSummary();
  if (isLoading) return <KPISkeletonRow count={4} className="2xl:grid-cols-4" />;
  return (
    <div className="grid grid-cols-2 gap-6 lg:grid-cols-4">
      <StatCard label="Accidents, 12 months" value={n(data?.last12Months, isError)} hint={data ? `${data.last90} in the last 90 days` : undefined} />
      <StatCard label="DOT recordable" value={n(data?.dotRecordableLast12Months, isError)} accent={data && data.dotRecordableLast12Months > 0 ? "danger" : undefined} hint="§390.5 rule, 12 months" />
      <StatCard label="Injuries / fatalities" value={isError || !data ? "—" : `${data.injuries} / ${data.fatalities}`} accent={data && data.fatalities > 0 ? "danger" : undefined} />
      <StatCard label="Post-accident tests due" value={n(data?.drugTestsOutstanding, isError)} accent={data && data.drugTestsOutstanding > 0 ? "warning" : undefined} />
    </div>
  );
}

export function ComplianceKpiStrip() {
  const { data, isLoading, isError } = useComplianceSummary();
  if (isLoading) return <KPISkeletonRow count={5} className="2xl:grid-cols-5" />;
  const docs = data ? data.docsDue + data.docsExpired : undefined;
  return (
    <div className="grid grid-cols-2 gap-6 md:grid-cols-3 2xl:grid-cols-5">
      <StatCard label="Documents due" value={isError || docs === undefined ? "—" : `${docs}${data?.docsTruncated ? "+" : ""}`} accent={!data ? undefined : data.docsExpired > 0 ? "danger" : data.docsDue > 0 ? "warning" : "success"} hint={data ? `${data.docsExpired} expired · ${data.docsDue} due` : undefined} />
      <StatCard label="Maintenance due" value={n(data ? data.maintenanceOverdue + data.maintenanceDueSoon : undefined, isError)} accent={!data ? undefined : data.maintenanceOverdue > 0 ? "danger" : data.maintenanceDueSoon > 0 ? "warning" : undefined} hint={data ? `${data.maintenanceOverdue} overdue` : undefined} />
      <StatCard label="Insurance" value={n(data ? data.insuranceExpired + data.insuranceExpiringSoon : undefined, isError)} accent={!data ? undefined : data.insuranceExpired > 0 ? "danger" : data.insuranceExpiringSoon > 0 ? "warning" : "success"} hint={data ? `${data.insuranceExpired} expired · ${data.insuranceExpiringSoon} expiring` : undefined} />
      <StatCard label="Active drivers" value={n(data?.activeDrivers, isError)} />
      <StatCard label="Active units" value={n(data?.activeUnits, isError)} />
    </div>
  );
}

export function BillingKpiStrip({ loads, compact = false }: { loads: LoadLike[]; compact?: boolean }) {
  const aging = arAging(loads);
  const pipeline = billingPipeline(loads);
  return (
    <div className={compact ? "grid grid-cols-1 gap-3 sm:grid-cols-2" : "grid grid-cols-2 gap-6 lg:grid-cols-4"}>
      <StatCard label="Outstanding AR" value={formatUSD(outstandingAR(loads))} />
      <StatCard label="Overdue (31+ days)" value={formatUSD(aging.overdue)} accent={aging.overdue > 0 ? "danger" : undefined} hint={aging.total > 0 ? `${Math.round((aging.overdue / aging.total) * 100)}% of open AR` : undefined} />
      <StatCard label="Unbilled, delivered" value={formatUSD(pipeline.unbilled)} accent={pipeline.unbilled > 0 ? "warning" : undefined} />
      <StatCard label="Paid transport" value={formatUSD(pipeline.paid)} info={{ what: "Base transport charges on invoices marked Paid. Excludes accessorials; this is not cash received.", why: "Use payment history for receipts, fees, write-offs and the full invoice balance." }} />
    </div>
  );
}
