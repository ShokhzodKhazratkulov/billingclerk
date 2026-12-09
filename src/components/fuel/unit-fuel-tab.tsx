"use client";

/**
 * A truck's Fuel tab (REF 297's "Fuel & MPG per unit"): gallons, cost,
 * average price and MPG from the odometer span — every number from ONE
 * reader (unitFuelSummary) — then the truck's purchases with Add.
 */
import { useState } from "react";
import { StatCard } from "@/components/stat-card";
import { Button } from "@/components/kit/button";
import { Card } from "@/components/kit/card";
import { Plus } from "@/components/kit/icons";
import { KPISkeletonRow, QueryError, TableSkeleton } from "@/components/kit/query-state";
import { formatUSD } from "@/lib/money";
import { formatGallons, formatMpg } from "@/lib/fuel/derive";
import { useMe } from "@/lib/hooks/use-me";
import { useFuel, useUnitFuelSummary, type FuelRow } from "@/lib/hooks/use-fuel";
import { FuelEntryDialog } from "./fuel-entry-dialog";
import { canWriteFuel } from "./fuel-section";
import { FuelTable } from "./fuel-table";

export function UnitFuelTab({ truckId }: { truckId: string }) {
  const { data: me } = useMe();
  const summary = useUnitFuelSummary(truckId, 12);
  const rows = useFuel({ truckId });
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<FuelRow | null>(null);
  const canWrite = canWriteFuel(me?.role);
  const s = summary.data;
  return (
    <div className="space-y-6">
      {summary.isLoading ? <KPISkeletonRow count={4} className="2xl:grid-cols-4" /> : summary.error ? <QueryError message={summary.error.message} onRetry={() => void summary.refetch()} /> : (
        <div className="grid grid-cols-2 gap-6 lg:grid-cols-4">
          <StatCard label="Fuel, 12 months" value={formatUSD(s?.totalCents ?? 0)} hint={`${s?.purchases ?? 0} purchases`} />
          <StatCard label="Gallons" value={formatGallons(s?.gallonsThousandths ?? 0)} />
          <StatCard label="Avg $/gal" value={s?.avgPricePerGallonCents === null || s?.avgPricePerGallonCents === undefined ? "—" : formatUSD(s.avgPricePerGallonCents)} />
          <StatCard label="MPG" value={formatMpg(s?.mpgHundredths ?? null)} hint={s?.milesSpan ? `${s.milesSpan.toLocaleString()} mi across ${s.readingsCount} odometer readings` : "Needs two odometer readings in the window"} info={{ what: "Miles per gallon over the last 12 months.", why: "Miles are the span between the oldest and newest odometer reading in the window (fuel receipts, DVIRs, work orders); gallons are every diesel/gasoline purchase in it. A period average, not a per-fill number." }} />
        </div>
      )}
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-semibold">Fuel purchases</h3>
        {canWrite ? <Button size="sm" onClick={() => setAdding(true)}><Plus weight="bold" /> Add purchase</Button> : null}
      </div>
      {rows.isLoading ? <Card className="p-0 overflow-hidden"><TableSkeleton rows={3} cols={8} /></Card> : rows.error ? <QueryError message={rows.error.message} onRetry={() => void rows.refetch()} /> : (
        <Card className="p-0 overflow-hidden"><FuelTable rows={rows.data?.items ?? []} onOpen={(r) => setEditing(r)} persistKey="fleet-unit-fuel" /></Card>
      )}
      {adding ? <FuelEntryDialog existing={null} defaultTruckId={truckId} open onClose={() => setAdding(false)} /> : null}
      {editing ? <FuelEntryDialog existing={editing} open onClose={() => setEditing(null)} /> : null}
    </div>
  );
}
