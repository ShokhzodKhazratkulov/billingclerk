"use client";

/**
 * The /fleet KPI strip (FLT-9; REF §8 BORROW 7 — placement, never
 * composition). Every tile is ONE authority's number: unit counts and open
 * defects from fleet/read.ts, documents due from listExpiringDocuments — the
 * same reader behind the compliance badge. Nothing here is summed across two
 * readers, which is the drift REF 297 recorded on QuickManage's own strip.
 */
import { useRouter } from "next/navigation";
import { StatCard } from "@/components/stat-card";
import { KPISkeletonRow } from "@/components/kit/query-state";
import { useFleetSummary } from "@/lib/hooks/use-fleet-units";

export function FleetKpiStrip() {
  const router = useRouter();
  const { data, isLoading, isError } = useFleetSummary();
  if (isLoading) return <KPISkeletonRow count={6} className="2xl:grid-cols-6" />;
  const v = (n: number | undefined) => (isError || n === undefined ? "—" : String(n));
  const docsTotal = (data?.docsDue ?? 0) + (data?.docsExpired ?? 0);
  return (
    <div className="grid grid-cols-2 md:grid-cols-3 2xl:grid-cols-6 gap-6">
      <StatCard
        label="Active units"
        value={v(data ? data.activeTrucks + data.activeTrailers : undefined)}
        hint={data ? `${data.activeTrucks} trucks · ${data.activeTrailers} trailers` : undefined}
      />
      <StatCard
        label="Out of service"
        value={v(data?.outOfService)}
        accent={data && data.outOfService > 0 ? "danger" : undefined}
      />
      <StatCard
        label="Documents due"
        value={isError || !data ? "—" : `${docsTotal}${data.docsTruncated ? "+" : ""}`}
        accent={!data ? undefined : data.docsExpired > 0 ? "danger" : data.docsDue > 0 ? "warning" : "success"}
        onClick={() => router.push("/compliance?tab=expiring")}
        hint={data ? `${data.docsExpired} expired · ${data.docsDue} due` : "Open compliance"}
      />
      <StatCard
        label="Open defects"
        value={v(data?.openDefects)}
        accent={data && data.openDefects > 0 ? "warning" : undefined}
      />
      <StatCard
        label="Maintenance due"
        value={v(data ? data.maintenanceOverdue + data.maintenanceDueSoon : undefined)}
        accent={!data ? undefined : data.maintenanceOverdue > 0 ? "danger" : data.maintenanceDueSoon > 0 ? "warning" : undefined}
        onClick={() => router.push("/compliance?tab=expiring")}
        hint={data ? `${data.maintenanceOverdue} overdue · ${data.maintenanceDueSoon} due soon` : "Open compliance"}
      />
      <StatCard label="Retired" value={v(data?.archived)} />
    </div>
  );
}
