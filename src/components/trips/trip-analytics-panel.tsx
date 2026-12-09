"use client";

import { Badge } from "@/components/kit/badge";
import { Card } from "@/components/kit/card";
import { BlockSkeleton, QueryError } from "@/components/kit/query-state";
import { useTripAnalytics } from "@/lib/hooks/use-trip-analytics";
import { formatUSD } from "@/lib/money";
import type {
  TripAnalyticsSummary,
  TripEquipmentMetric,
  TripOnTimeMetric,
} from "@/lib/trips/analytics";
import type { TripListQuery } from "@/lib/trips/contract";

function percent(bps: number | null): string {
  if (bps === null) return "—";
  return `${(bps / 100).toLocaleString("en-US", { maximumFractionDigits: 2 })}%`;
}

function MetricCard({
  label,
  value,
  detail,
  accent = false,
}: {
  label: string;
  value: string;
  detail: string;
  accent?: boolean;
}) {
  return (
    <div className={`border-l-2 px-4 py-3 ${accent ? "border-primary bg-primary/5" : "border-border-strong bg-muted/25"}`}>
      <p className="text-xs font-semibold uppercase tracking-[0.12em] text-muted-foreground">{label}</p>
      <p className="mt-1 font-mono text-xl font-bold tabular-nums text-foreground">{value}</p>
      <p className="mt-1 text-xs leading-5 text-muted-foreground">{detail}</p>
    </div>
  );
}

function rateDetail(metric: TripOnTimeMetric): string {
  return `${metric.measuredCount} of ${metric.commitmentCount} appointments measured`;
}

function EquipmentList({
  title,
  rows,
}: {
  title: string;
  rows: TripEquipmentMetric[];
}) {
  return (
    <div className="min-w-0">
      <div className="mb-2 flex items-center justify-between gap-3">
        <h3 className="text-sm font-bold uppercase tracking-[0.12em] text-foreground">{title}</h3>
        <span className="text-xs text-muted-foreground">Gross + confirmed contribution</span>
      </div>
      {rows.length === 0 ? (
        <div className="border-l-2 border-border px-3 py-4 text-xs text-muted-foreground">
          No Trips in this view.
        </div>
      ) : (
        <div className="max-h-64 divide-y divide-border overflow-y-auto border-y border-border">
          {rows.map((row) => (
            <div key={row.id ?? row.label} className="grid grid-cols-2 items-center gap-3 px-2 py-3 text-sm sm:grid-cols-[minmax(0,1fr)_auto_auto] sm:gap-4">
              <div className="col-span-2 min-w-0 sm:col-span-1">
                <p className="truncate font-semibold text-foreground">{row.label}</p>
                <p className="text-xs text-muted-foreground">
                  {row.tripCount} {row.tripCount === 1 ? "Trip" : "Trips"} · {row.confirmedTripCount} pay-confirmed · {percent(row.contributionMarginBps)} margin
                </p>
              </div>
              <div className="text-right">
                <p className="font-mono tabular-nums text-foreground">{formatUSD(row.grossCents)}</p>
                <p className="text-xs text-muted-foreground">gross</p>
              </div>
              <div className="text-right">
                <p className="font-mono font-semibold tabular-nums text-foreground">
                  {row.contributionCents === null ? "—" : formatUSD(row.contributionCents)}
                </p>
                <p className="text-xs text-muted-foreground">contribution</p>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function AnalyticsContent({ data }: { data: TripAnalyticsSummary }) {
  const { scope, money, service, workflow, equipment } = data;
  const confirmedCoverage = `${scope.confirmedTripCount} of ${scope.completedTripCount} completed Trips have confirmed pay`;
  return (
    <>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6">
        <MetricCard
          label="Trip gross"
          value={formatUSD(money.tripGrossCents)}
          detail={`${scope.loadCount} active ${scope.loadCount === 1 ? "load" : "loads"}`}
          accent
        />
        <MetricCard
          label="Confirmed contribution"
          value={money.confirmedContributionCents === null ? "—" : formatUSD(money.confirmedContributionCents)}
          detail={money.confirmedTripPayCents === null
            ? confirmedCoverage
            : `Driver pay ${formatUSD(money.confirmedTripPayCents)} · ${confirmedCoverage}`}
        />
        <MetricCard
          label="Gross yield"
          value={money.grossPerLoadCents === null ? "—" : `${formatUSD(money.grossPerLoadCents)}/load`}
          detail={money.grossPerVehicleCents === null
            ? `${scope.vehicleCoveredTripCount} of ${scope.vehicleEligibleTripCount} loaded Trips have movement coverage`
            : `${formatUSD(money.grossPerVehicleCents)} per vehicle`}
        />
        <MetricCard
          label="Average dwell"
          value={service.averageDwellMinutes === null ? "—" : `${service.averageDwellMinutes} min`}
          detail={`${service.dwellMeasuredStopCount} of ${service.departedStopCount} departed stops measured`}
        />
        <MetricCard
          label="On-time arrival"
          value={`${percent(service.pickup.rateBps)} / ${percent(service.delivery.rateBps)}`}
          detail={`Pickup / delivery · ${rateDetail(service.pickup)}; ${rateDetail(service.delivery)}`}
        />
        <MetricCard
          label="Needs office action"
          value={`${workflow.awaitingCloseCount} / ${workflow.awaitingSettlementCount}`}
          detail="Awaiting close / awaiting settlement"
        />
      </div>

      <div className="mt-5 grid gap-5 lg:grid-cols-2">
        <EquipmentList title="Truck revenue & contribution" rows={equipment.trucks} />
        <EquipmentList title="Trailer revenue & contribution" rows={equipment.trailers} />
      </div>
    </>
  );
}

export function TripAnalyticsPanel({
  filters,
  enabled = true,
}: {
  filters: TripListQuery;
  enabled?: boolean;
}) {
  const query = useTripAnalytics(filters, enabled);
  return (
    <section aria-labelledby="trip-performance-heading" className="mb-6">
      <Card className="gap-0 p-4 shadow-none">
        <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
          <div>
            <p className="text-xs font-semibold uppercase tracking-[0.12em] text-primary">Measured operations</p>
            <h2 id="trip-performance-heading" className="mt-1 text-base font-bold text-foreground">Trip performance</h2>
          </div>
          <Badge variant="outline">Current board filters</Badge>
        </div>
        {query.isLoading ? (
          <BlockSkeleton className="h-52" />
        ) : query.error ? (
          <QueryError message={query.error.message} onRetry={() => void query.refetch()} />
        ) : query.data ? (
          <AnalyticsContent data={query.data} />
        ) : null}
      </Card>
    </section>
  );
}
