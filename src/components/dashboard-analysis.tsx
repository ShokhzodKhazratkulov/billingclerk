"use client";

/**
 * DashboardAnalysis — the dashboard's deep-analysis zones (Profit Engine, Fleet &
 * Ops Pulse, Strategy & Exceptions), extracted out of page.tsx so the default
 * dashboard view stays glanceable (~10 cards) and this ~17-card block loads behind
 * a "View analysis" toggle. Non-data-literate owners see the essentials (KPIs +
 * Needs Attention + AR command center + trend) first; power users expand this for
 * the ranked bars and histograms.
 *
 * Pure presentation: every figure is passed in already-derived (integer CENTS,
 * memoized in page.tsx's `m` memo — this component never re-fetches or re-computes).
 * Money is formatted with formatUSD at the edge only (AGENTS.md).
 */
import Link from "next/link";
import { ArrowRight, Warning } from "@/components/kit/icons";
import { cn } from "@/lib/utils";
import { formatUSD } from "@/lib/money";
import { Card } from "@/components/kit/card";
import { InfoHint } from "@/components/kit/info-hint";
import { DASHBOARD_HINTS } from "@/lib/dashboard-hints";
import { StatCard } from "@/components/stat-card";
import RankedBar from "@/components/ranked-bar";
import { PayVelocity } from "@/components/pay-velocity";
import type {
  DriverRow,
  TopBrokers,
  LaneRow,
  PerCarEconomics,
  DispatchPulse,
  FleetRow,
  CycleHistogram,
  NewVsRepeat,
} from "@/lib/cockpit-engine";

export interface DashboardAnalysisProps {
  windowNoun: string;
  perCar: PerCarEconomics;
  driverRows: DriverRow[];
  brokers: TopBrokers;
  lanes: LaneRow[];
  dispatch: DispatchPulse;
  fleet: FleetRow[];
  mix: NewVsRepeat;
  cycle: CycleHistogram;
  driverPayPending: number;
  onBrokerRevenueClick: (name: string) => void;
  onDispatchClick: () => void;
}

export function DashboardAnalysis({
  windowNoun,
  perCar,
  driverRows,
  brokers,
  lanes,
  dispatch,
  fleet,
  mix,
  cycle,
  driverPayPending,
  onBrokerRevenueClick,
  onDispatchClick,
}: DashboardAnalysisProps) {
  return (
    <div className="grid grid-cols-1 gap-6">
      {/* ── ZONE 4 — Profit engine: who & what produces the money. Driver
          scorecard + top brokers (concentration-flagged) + top lanes + the
          per-car economics strip. All ranked by margin contribution. */}
      <section className="space-y-5">
        <div className="flex items-baseline gap-2">
          <span className="flex items-center gap-2">
            <h2 className="text-lg font-bold tracking-tight text-foreground">Direct-load profit</h2>
            <InfoHint what={DASHBOARD_HINTS.perCar.what} why={DASHBOARD_HINTS.perCar.why} label="Direct-load profit" />
          </span>
          {/* These four passes (per-car / drivers / brokers / lanes) follow the
              Zone-1 window toggle — they rank the selected period, not all-time. */}
          <span className="text-xs text-muted-foreground">· {windowNoun} · Trip contribution is on the Trips board</span>
        </div>

        {/* Per-car economics strip — the rate-quality yardstick (our honest
            RPM substitute), three KPIs across the top. */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-6">
          <StatCard
            label="$ / car"
            value={perCar.grossPerCarCents != null ? formatUSD(perCar.grossPerCarCents) : "—"}
            hint={`${perCar.cars} cars · ${perCar.loads} loads`}
          />
          <StatCard
            label="Cars / load"
            value={perCar.carsPerLoad != null ? perCar.carsPerLoad.toFixed(1) : "—"}
          />
          <StatCard
            label="Margin / car"
            value={perCar.marginPerCarCents != null ? formatUSD(perCar.marginPerCarCents) : "—"}
            accent="success"
          />
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          {/* Driver scorecard — ranked by margin contribution. */}
          <Card className="gap-0 p-6">
            <div className="mb-4">
              <span className="flex items-center gap-2">
                <h3 className="text-base font-bold text-primary">Driver Scorecard</h3>
                <InfoHint what={DASHBOARD_HINTS.driverScorecard.what} why={DASHBOARD_HINTS.driverScorecard.why} label="Driver Scorecard" />
              </span>
              <p className="mt-1 text-sm leading-5 text-muted-foreground">Ranked by margin contribution</p>
            </div>
            {driverRows.length === 0 ? (
              <p className="text-xs text-muted-foreground py-8 text-center">No assigned loads with financials yet.</p>
            ) : (
              <RankedBar
                valueLabel="Margin"
                rows={driverRows.map((d) => ({
                  id: d.driverId,
                  label: d.name,
                  value: d.marginCents,
                  sub: `${d.loads} load${d.loads === 1 ? "" : "s"} · ${d.cars} cars${d.realizedMarginPct != null ? ` · ${d.realizedMarginPct.toFixed(0)}% margin` : ""}`,
                }))}
              />
            )}
          </Card>

          {/* Top brokers — by revenue, top bar red if >30% concentration. */}
          <Card className="gap-0 p-6">
            <div className="mb-4 flex items-start justify-between gap-3">
              <div>
                <span className="flex items-center gap-2">
                  <h3 className="text-base font-bold text-primary">Top Brokers</h3>
                  <InfoHint what={DASHBOARD_HINTS.topBrokers.what} why={DASHBOARD_HINTS.topBrokers.why} label="Top Brokers" />
                </span>
                <p className="mt-1 text-sm leading-5 text-muted-foreground">By revenue</p>
              </div>
              {brokers.concentrated && brokers.topSharePct != null && (
                <span className="inline-flex items-center gap-2 rounded-md bg-danger-bg px-2 py-1 text-xs font-semibold text-danger">
                  <Warning className="w-3 h-3" weight="bold" aria-hidden />
                  {brokers.topSharePct.toFixed(0)}% one broker
                </span>
              )}
            </div>
            {brokers.rows.length === 0 ? (
              <p className="text-xs text-muted-foreground py-8 text-center">No broker revenue yet.</p>
            ) : (
              <RankedBar
                valueLabel="Revenue"
                // Revenue chart → revenue drill (not the overdue handler). The
                // synthetic "Other (N)" aggregate row maps to no single broker,
                // so its click is a no-op.
                onRowClick={(name: string) => { if (!name.startsWith("Other (")) onBrokerRevenueClick(name); }}
                rows={brokers.rows.map((b) => ({
                  id: b.name,
                  label: b.name,
                  value: b.grossCents,
                  sub: `${b.loads} load${b.loads === 1 ? "" : "s"}`,
                  // Flag the single biggest broker red when the org is concentrated.
                  flag: brokers.concentrated && b.name === brokers.rows[0]?.name,
                }))}
              />
            )}
          </Card>
        </div>

        {/* Top lanes — by total margin, full width. */}
        <Card className="gap-0 p-6">
          <div className="mb-4">
            <span className="flex items-center gap-2">
              <h3 className="text-base font-bold text-primary">Top Lanes</h3>
              <InfoHint what={DASHBOARD_HINTS.topLanes.what} why={DASHBOARD_HINTS.topLanes.why} label="Top Lanes" />
            </span>
            <p className="mt-1 text-sm leading-5 text-muted-foreground">By total margin contribution</p>
          </div>
          {lanes.length === 0 ? (
            <p className="text-xs text-muted-foreground py-8 text-center">No completed lanes yet.</p>
          ) : (
            <RankedBar
              valueLabel="Margin"
              rows={lanes.map((l) => ({
                id: l.key,
                label: l.key,
                value: l.marginCents,
                sub: `${l.loads} load${l.loads === 1 ? "" : "s"} · ${l.cars} cars${l.marginPerCarCents != null ? ` · ${formatUSD(l.marginPerCarCents)}/car` : ""}`,
              }))}
            />
          )}
        </Card>
      </section>

      {/* ── ZONE 5 — Fleet & ops pulse: the dispatcher's surface. A glanceable
          status + exception strip (NOT a second board — full board is /dispatch)
          + fleet utilization. Honest caveat: dates entered, not GPS-confirmed. */}
      <section className="space-y-5">
        <div className="flex items-center justify-between">
          <span className="flex items-center gap-2">
            <h2 className="text-lg font-bold tracking-tight text-foreground">Fleet &amp; Ops Pulse</h2>
            <InfoHint what={DASHBOARD_HINTS.dispatchPulse.what} why={DASHBOARD_HINTS.dispatchPulse.why} label="Fleet & Ops Pulse" />
          </span>
          <span className="text-xs text-muted-foreground">status = entered dates, not GPS</span>
        </div>

        <Card className="gap-0 p-6">
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-4">
            {[
              { label: "Pending", value: dispatch.pending, tone: "" },
              { label: "In transit", value: dispatch.inTransit, tone: "" },
              { label: "Delivered", value: dispatch.delivered, tone: "" },
              { label: "Unassigned", value: dispatch.unassigned, tone: dispatch.unassigned > 0 ? "text-warning" : "" },
              { label: "Past pickup", value: dispatch.pastPickup, tone: dispatch.pastPickup > 0 ? "text-danger" : "" },
              { label: "Past delivery", value: dispatch.pastDelivery, tone: dispatch.pastDelivery > 0 ? "text-danger" : "" },
            ].map((s) => (
              <button
                key={s.label}
                type="button"
                onClick={onDispatchClick}
                className="text-left rounded-md -m-1.5 p-1.5 hover:bg-muted/60 transition-colors cursor-pointer"
              >
                <p className={cn("text-2xl font-semibold tracking-tight tabular-nums", s.tone || "text-foreground")}>{s.value}</p>
                <p className="mt-1 text-sm font-medium text-muted-foreground">{s.label}</p>
              </button>
            ))}
          </div>
        </Card>

        <Card className="gap-0 p-6">
          <div className="mb-4 flex items-start justify-between gap-3">
            <div>
              <span className="flex items-center gap-2">
                <h3 className="text-base font-bold text-primary">Fleet Utilization</h3>
                <InfoHint what={DASHBOARD_HINTS.fleetUtilization.what} why={DASHBOARD_HINTS.fleetUtilization.why} label="Fleet Utilization" />
              </span>
              <p className="mt-1 text-sm leading-5 text-muted-foreground">Loads delivered per driver, this week</p>
            </div>
            {fleet.length > 0 && (
              <span className="text-xs font-medium text-muted-foreground tabular-nums">
                {fleet.filter((f) => f.idle).length} of {fleet.length} idle
              </span>
            )}
          </div>
          {fleet.length === 0 ? (
            <p className="text-xs text-muted-foreground py-8 text-center">No active drivers yet.</p>
          ) : (
            <RankedBar
              valueLabel="Loads"
              format={(n: number) => `${n} load${n === 1 ? "" : "s"}`}
              rows={fleet.map((f) => ({
                id: f.driverId,
                label: f.name,
                // Idle drivers pass a REAL 0 (not a 0.01 fake — which rendered
                // as full-width bars when the whole fleet was idle, since the
                // axis auto-scales to dataMax). Recharts still renders the
                // labeled category row at zero width; the red flag + "idle this
                // week" sub mark it as the action item.
                value: f.loads,
                sub: f.idle ? "idle this week" : `${f.cars} cars`,
                flag: f.idle,
              }))}
            />
          )}
        </Card>
      </section>

      {/* ── ZONE 6 — Strategy & exceptions: the weekly read. Pay-velocity,
          new-vs-repeat growth pulse, cycle-time distribution, unsettled pay. */}
      <section className="space-y-5">
        <h2 className="text-lg font-bold tracking-tight text-foreground">Strategy &amp; Exceptions</h2>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <PayVelocity />

          {/* New vs repeat broker revenue — follows the Zone-1 window toggle
              (newVsRepeat(loads, windowDays)); label + empty-state read the
              selected period so they never disagree with the numbers below. */}
          <Card className="gap-0 p-6">
            <div className="mb-4">
              <span className="flex items-center gap-2">
                <h3 className="text-base font-bold text-primary">New vs Repeat ({windowNoun})</h3>
                <InfoHint what={DASHBOARD_HINTS.newVsRepeat.what} why={DASHBOARD_HINTS.newVsRepeat.why} label="New vs Repeat" />
              </span>
              <p className="mt-1 text-sm leading-5 text-muted-foreground">{mix.newBrokers} new broker{mix.newBrokers === 1 ? "" : "s"} this period</p>
            </div>
            {mix.newRevenueCents + mix.repeatRevenueCents === 0 ? (
              <p className="text-xs text-muted-foreground py-8 text-center">No revenue in the selected period.</p>
            ) : (
              <>
                <div className="flex h-3 w-full overflow-hidden rounded-full bg-muted mb-4">
                  <div className="bg-primary" style={{ width: `${(mix.newRevenueCents / (mix.newRevenueCents + mix.repeatRevenueCents)) * 100}%` }} />
                  <div className="bg-muted-foreground/40" style={{ width: `${(mix.repeatRevenueCents / (mix.newRevenueCents + mix.repeatRevenueCents)) * 100}%` }} />
                </div>
                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <p className="text-xs text-muted-foreground">New</p>
                    <p className="money-display text-lg text-foreground tabular-nums">{formatUSD(mix.newRevenueCents)}</p>
                  </div>
                  <div className="text-right">
                    <p className="text-xs text-muted-foreground">Repeat</p>
                    <p className="money-display text-lg text-foreground tabular-nums">{formatUSD(mix.repeatRevenueCents)}</p>
                  </div>
                </div>
              </>
            )}
          </Card>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          {/* Load cycle time histogram (pickup→delivery). */}
          <Card className="gap-0 p-6">
            <div className="mb-4 flex items-start justify-between gap-3">
              <div>
                <span className="flex items-center gap-2">
                  <h3 className="text-base font-bold text-primary">Load Cycle Time</h3>
                  <InfoHint what={DASHBOARD_HINTS.loadCycleTime.what} why={DASHBOARD_HINTS.loadCycleTime.why} label="Load Cycle Time" />
                </span>
                <p className="mt-1 text-sm leading-5 text-muted-foreground">Pickup → delivery (entered dates)</p>
              </div>
              {cycle.median != null && (
                <span className="text-xs font-medium text-foreground tabular-nums">median {cycle.median}d</span>
              )}
            </div>
            {cycle.median == null ? (
              <p className="text-xs text-muted-foreground py-8 text-center">No completed loads with both dates yet.</p>
            ) : (
              <RankedBar
                valueLabel="Loads"
                format={(n: number) => `${n} load${n === 1 ? "" : "s"}`}
                rows={cycle.buckets.map((b) => ({
                  id: b.label,
                  label: b.label,
                  value: b.count,
                  // The 8+ bucket is the chase-list — flag it red when populated.
                  flag: b.label === "8+d" && b.count > 0,
                }))}
              />
            )}
          </Card>

          {/* Driver pay pending — cash to reserve before spending AR. */}
          <Card className="gap-0 p-6 flex flex-col justify-between">
            <div>
              <span className="flex items-center gap-2">
                <h3 className="text-base font-bold text-warning">Direct-load pay pending</h3>
                <InfoHint what={DASHBOARD_HINTS.driverPayPending.what} why={DASHBOARD_HINTS.driverPayPending.why} label="Direct-load pay pending" />
              </span>
              <p className="mt-1 text-sm leading-5 text-muted-foreground">Unsettled direct-load pay · Trip pay is tracked per Trip</p>
            </div>
            <div className="mt-6">
              <p className="money-display text-3xl text-foreground tracking-tight">{formatUSD(driverPayPending)}</p>
              <Link href="/settlements" className="mt-3 inline-flex items-center gap-2 text-sm font-semibold text-primary hover:underline">
                Run settlements <ArrowRight className="w-3 h-3" weight="bold" />
              </Link>
            </div>
          </Card>
        </div>
      </section>
    </div>
  );
}
