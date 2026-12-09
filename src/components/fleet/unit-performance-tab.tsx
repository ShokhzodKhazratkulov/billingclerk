"use client";

/**
 * A unit's Performance tab (FLT-5): the same row the /fleet Performance
 * table shows, as tiles, with the period control. A trailer carries cost
 * only — revenue is credited to trucks once, never doubled onto the trailer.
 */
import { useState } from "react";
import { KPISkeletonRow, QueryError } from "@/components/kit/query-state";
import { StatCard } from "@/components/stat-card";
import { formatPerMile } from "@/lib/fleet/economics-derive";
import type { FleetUnitKind } from "@/lib/fleet/validation";
import { formatGallons, formatMpg } from "@/lib/fuel/derive";
import { useUnitEconomics } from "@/lib/hooks/use-fleet-economics";
import { formatUSD } from "@/lib/money";
import { milesLabel } from "./economics-table";
import { PeriodPicker, initialPeriod, rangeOf, type PeriodState } from "./period-picker";

export function UnitPerformanceTab({ kind, id }: { kind: FleetUnitKind; id: string }) {
  const [period, setPeriod] = useState<PeriodState>(() => initialPeriod("this-month"));
  const range = rangeOf(period);
  const query = useUnitEconomics(kind, id, range);
  const r = query.data?.row;
  return (
    <div className="space-y-4">
      <PeriodPicker value={period} onChange={setPeriod} />
      {query.isLoading ? <KPISkeletonRow count={4} className="2xl:grid-cols-4" /> : query.error ? <QueryError message={query.error.message} onRetry={() => void query.refetch()} /> : r ? (
        <>
          <div className="grid grid-cols-2 gap-6 lg:grid-cols-4">
            {kind === "truck" ? <StatCard label="Revenue" value={formatUSD(r.revenueCents)} hint={`${r.loads} loads delivered on this truck`} info={{ what: "Invoice face value of loads delivered in the period on this truck.", why: "The truck stamped on the load at release — loads with no truck sit in the fleet's Unattributed bucket, never here." }} /> : null}
            {kind === "truck" ? <StatCard label="Driver pay" value={formatUSD(r.driverPayCents)} /> : null}
            {kind === "truck" ? <StatCard label="Fuel" value={formatUSD(r.fuelCents)} hint={`${formatGallons(r.gallonsThousandths)} gal`} /> : null}
            <StatCard label="Maintenance" value={formatUSD(r.maintenanceCents)} hint="Work orders completed in the period" />
          </div>
          {kind === "truck" ? (
            <div className="grid grid-cols-2 gap-6 lg:grid-cols-4">
              <StatCard label="Margin" value={formatUSD(r.marginCents)} accent={r.marginCents < 0 ? "danger" : undefined} info={{ what: "Revenue − driver pay − fuel − maintenance.", why: "Every term is this unit's own; nothing is allocated from fleet overhead." }} />
              <StatCard label="Revenue per mile" value={formatPerMile(r.rpmCents)} hint={milesLabel(r)} />
              <StatCard label="Cost per mile" value={formatPerMile(r.cpmCents)} hint={milesLabel(r)} />
              <StatCard label="MPG" value={formatMpg(r.mpgHundredths)} hint={r.milesSpan ? `${r.milesSpan.toLocaleString()} mi across ${r.readingsCount} odometer readings` : "Needs two odometer readings in the period"} />
            </div>
          ) : (
            <p className="text-xs text-muted-foreground">A trailer carries cost only; the revenue of the loads it hauled is credited to the truck that pulled it.</p>
          )}
        </>
      ) : null}
    </div>
  );
}
