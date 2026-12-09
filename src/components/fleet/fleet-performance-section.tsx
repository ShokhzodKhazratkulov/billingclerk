"use client";

/**
 * /fleet Performance (FLT-5): fleet totals, the Unattributed bucket, then the
 * per-unit table — all from ONE response of ONE fold, so a tile can never
 * disagree with its row. The Unattributed card is pinned above the table on
 * purpose: revenue whose truck is unknown is reported as such, never rolled
 * onto the busiest unit (PLAN §7 BEAT "refuse the KPI tab until attribution
 * is honest").
 */
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Card } from "@/components/kit/card";
import { KPISkeletonRow, QueryError, TableSkeleton } from "@/components/kit/query-state";
import { StatCard } from "@/components/stat-card";
import { formatPerMile } from "@/lib/fleet/economics-derive";
import { unitHref } from "@/lib/fleet/view";
import { useFleetEconomics, type EconomicsCell } from "@/lib/hooks/use-fleet-economics";
import { formatUSD } from "@/lib/money";
import { EconomicsTable, milesLabel } from "./economics-table";
import { PeriodPicker, initialPeriod, rangeOf, type PeriodState } from "./period-picker";

const HINTS = {
  revenue: { what: "Invoice face value (rate + accessorials) of loads delivered in the period.", why: "Credited to the truck the load was released on — the equipment snapshot on the load, not whoever drives that truck today." },
  margin: { what: "Revenue − driver pay − fuel − completed work orders.", why: "Driver pay is the load's settled rate; fuel is every live purchase on the truck; maintenance is every work order completed in the period, trailers included." },
  rpm: { what: "Revenue per mile over loads that carry miles.", why: "Miles come from the load's rate-con, manual entry or lane lookup; loads without miles are counted but excluded from the ratio, and the table shows the coverage." },
  cpm: { what: "Cost per mile: (driver pay + fuel + maintenance) ÷ the same miles.", why: "One attribution gate for both ratios, so RPM and CPM are comparable on every row." },
} as const;

export function UnattributedCard({ cell }: { cell: EconomicsCell }) {
  if (cell.loads === 0) return null;
  return (
    <Card className="border-warning/50 bg-warning/5 p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-sm font-semibold">Unattributed — {cell.loads} delivered load{cell.loads === 1 ? "" : "s"} with no truck on record</h3>
        <span className="text-xs text-muted-foreground">Assign the truck on the load (or release it on a trip) to move it onto a unit.</span>
      </div>
      <dl className="mt-3 grid grid-cols-2 gap-x-6 gap-y-1 text-sm sm:grid-cols-4">
        <div><dt className="text-2xs uppercase tracking-wide text-muted-foreground">Revenue</dt><dd className="tabular-nums">{formatUSD(cell.revenueCents)}</dd></div>
        <div><dt className="text-2xs uppercase tracking-wide text-muted-foreground">Driver pay</dt><dd className="tabular-nums">{formatUSD(cell.driverPayCents)}</dd></div>
        <div><dt className="text-2xs uppercase tracking-wide text-muted-foreground">Miles</dt><dd className="tabular-nums">{milesLabel(cell)}</dd></div>
        <div><dt className="text-2xs uppercase tracking-wide text-muted-foreground">RPM</dt><dd className="tabular-nums">{formatPerMile(cell.rpmCents)}</dd></div>
      </dl>
    </Card>
  );
}

export function FleetPerformanceSection() {
  const router = useRouter();
  const [period, setPeriod] = useState<PeriodState>(() => initialPeriod("this-month"));
  const range = rangeOf(period);
  const query = useFleetEconomics(range);
  const t = query.data?.totals;
  return (
    <div className="space-y-4">
      <PeriodPicker value={period} onChange={setPeriod} />
      {query.isLoading ? <KPISkeletonRow count={6} className="2xl:grid-cols-6" /> : query.error ? <QueryError message={query.error.message} onRetry={() => void query.refetch()} /> : t ? (
        <div className="grid grid-cols-2 gap-6 md:grid-cols-3 2xl:grid-cols-6">
          <StatCard label="Revenue" value={formatUSD(t.revenueCents)} hint={`${t.loads} loads delivered`} info={HINTS.revenue} />
          <StatCard label="Driver pay" value={formatUSD(t.driverPayCents)} />
          <StatCard label="Fuel" value={formatUSD(t.fuelCents)} />
          <StatCard label="Maintenance" value={formatUSD(t.maintenanceCents)} />
          <StatCard label="Margin" value={formatUSD(t.marginCents)} accent={t.marginCents < 0 ? "danger" : undefined} info={HINTS.margin} />
          <StatCard label="RPM / CPM" value={`${formatPerMile(t.rpmCents)} · ${formatPerMile(t.cpmCents)}`} hint={milesLabel(t)} info={HINTS.rpm} />
        </div>
      ) : null}
      {query.data ? <UnattributedCard cell={query.data.unattributed} /> : null}
      {query.data && query.data.totals.loadsWithoutRate > 0 ? (
        <p className="text-xs text-muted-foreground">{query.data.totals.loadsWithoutRate} delivered load{query.data.totals.loadsWithoutRate === 1 ? " has" : "s have"} no rate entered — counted as loads, contributing $0.</p>
      ) : null}
      {query.isLoading ? <Card className="p-0 overflow-hidden"><TableSkeleton rows={4} cols={10} /></Card> : query.data ? (
        <Card className="p-0 overflow-hidden"><EconomicsTable rows={query.data.units} onOpen={(r) => router.push(`${unitHref(r.kind, r.id)}?tab=performance`)} persistKey="fleet-performance" /></Card>
      ) : null}
    </div>
  );
}
