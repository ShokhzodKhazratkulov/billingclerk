"use client";

/**
 * Dashboard overview (/). The at-a-glance home: KPI tiles, the revenue trend
 * chart, and exception cards that route the operator into the work that needs
 * attention (Dispatch / Billing). It is NOT the load table — that lives on
 * /dispatch (DispatchBoard). New Load lives in the shared AppShell top bar (one
 * button + one sidebar for every route). Numbers derive from useLoads()/useDrivers().
 *
 * Money is integer CENTS (AGENTS.md): revenue sums raw cents, formatted only at
 * the edge via formatUSD.
 */
import React, { useState, useEffect, useMemo } from "react";
import {
  CurrencyDollar as DollarSign,
  Clock,
  User,
  WarningCircle as AlertCircle,
  CaretDown,
  ChartLineUp,
} from "@/components/kit/icons";
import dynamic from "next/dynamic";
import { cn } from "@/lib/utils";
import { authClient } from "@/lib/auth-client";
import { formatUSD } from "@/lib/money";
import { useRouter } from "next/navigation";
import { AppShell } from "@/components/kit/app-shell";
import { PageHeader } from "@/components/kit/page-header";
import { OnboardingChecklist } from "@/components/onboarding-checklist";
import { useLoads, useDrivers } from "@/lib/hooks/use-loads";
// PERF: lazy-load the revenue chart. recharts (~150KB parsed, pulls d3 internals)
// was statically imported → bundled into the dashboard route's critical JS, so the
// browser had to download+parse it before first paint. Simple pages (Drivers) have
// no recharts and load fast — that asymmetry WAS the slow-dashboard bug. next/dynamic
// (ssr:false) splits recharts into its own chunk that loads on mount; the page shell
// + KPIs paint immediately and the chart fills in behind a skeleton. This is the
// pattern every P-DASH.1 chart will follow so the cockpit never re-bloats first paint.
const RevenueTrendChart = dynamic(() => import("@/components/RevenueTrendChart"), {
  ssr: false,
  loading: () => (
    <div className="rounded-xl border bg-card p-6">
      <ChartLoadingState label="Loading chart…" />
    </div>
  ),
});
// Deep-analysis zones (Profit Engine / Fleet Pulse / Strategy) are collapsed by
// default AND lazy-loaded — their recharts ranked bars stay entirely out of the
// route's critical bundle until the owner clicks "View analysis" (same PR-#38
// perf pattern as the trend chart, now applied to a whole zone block).
const DashboardAnalysis = dynamic(
  () => import("@/components/dashboard-analysis").then((m) => m.DashboardAnalysis),
  {
    ssr: false,
    loading: () => <div className="h-[400px] w-full rounded-xl bg-muted animate-pulse" />,
  }
);
import { Button } from "@/components/kit/button";
import { KPISkeleton, BlockSkeleton, ChartLoadingState } from "@/components/kit/query-state";
import { StatCard } from "@/components/stat-card";
import { DashboardExceptionCard as ExceptionCard } from "@/components/dashboard-exception-card";
import { ComplianceDashboardCard } from "@/components/compliance/compliance-dashboard-card";
import { ArAgingBar } from "@/components/ar-aging-bar";
import { BillingPipeline } from "@/components/billing-pipeline";
import { OverdueCallList } from "@/components/overdue-call-list";
import { DrillDownDrawer } from "@/components/drill-down-drawer";
import {
  arAging,
  topOverdueByCustomer,
  billingPipeline,
  outstandingAR,
  pendingDriverPay,
  resolveDrill,
  loadsInAgingBucket,
  loadsInPipeline,
  type AgingBucketKey,
  type PipelineKey,
  type DashboardDrillAmount,
} from "@/lib/dashboard-metrics";
import {
  windowRevenue,
  windowMarginPct,
  windowDSO,
  bookedForward,
  weeklySeries,
  type WindowValue,
} from "@/lib/cockpit-metrics";
import {
  driverScorecard,
  topBrokers,
  topLanes,
  perCarEconomics,
  dispatchPulse,
  fleetUtilization,
  cycleTimeHistogram,
  newVsRepeat,
  loadUrgency,
  dispatchViewCounts,
} from "@/lib/cockpit-engine";
import { dayNumberUTC } from "@/lib/date-utils";
import { needsReviewDispatchHref, dispatchQueueHref } from "@/lib/dispatch-filters";
import { DASHBOARD_HINTS } from "@/lib/dashboard-hints";
import type { Load } from "@/lib/hooks/use-loads";
import { useTripSettings } from "@/lib/hooks/use-trip-settings";
import { defaultOperationsHref } from "@/lib/trips/settings-contract";
import { isTripExecutedLoad } from "@/lib/trips/execution-scope";

// ─── DASHBOARD OVERVIEW ───

export default function Dashboard() {
  const router = useRouter();
  // Drill-down: which subset of loads is open in the slide-over (null = closed).
  const [drill, setDrill] = useState<{ title: string; loads: Load[]; amountBasis: DashboardDrillAmount } | null>(null);
  // Zone-1 KPI window toggle + the Zone-4 profit engine now share this trailing
  // window (weekly/monthly/quarterly/annual). Sparklines + the Zone-2 trend chart
  // stay on their own fixed windows (12-week / 12-month) — not wired to this.
  const [windowDays, setWindowDays] = useState<7 | 30 | 90 | 365>(30);
  // Progressive disclosure: the deep-analysis zones (Profit Engine / Fleet Pulse /
  // Strategy — ~17 cards) are collapsed by default so the glance view is the
  // ~10 essentials (KPIs + Needs Attention + AR command center + trend). A
  // non-data-literate owner sees what they act on; power users expand for the
  // ranked bars and histograms.
  const [showAnalysis, setShowAnalysis] = useState(false);

  // Queries fetch on mount (auth enforced server-side); the redirect-gate below
  // bounces unauthed users. Default to [] so derivations never see undefined.
  // isLoading is the FIRST-load flag (no cached data yet) — we gate the KPI
  // tiles + zones on it below so a cold fetch shows skeletons, NEVER a real
  // "$0.00" / empty state, which reads as "the company earned nothing".
  const { data: loads = [], isLoading: loadsLoading } = useLoads();
  const { data: drivers = [], isLoading: driversLoading } = useDrivers();
  const { data: tripSettings } = useTripSettings();
  const isLoading = loadsLoading || driversLoading;

  // Dashboard metric derivations (P10) — integer CENTS, formatted only at the
  // edge. All pure over the loads array we already hold; no new data layer.
  // PERF: memoized on `loads` — these 9 passes (aging/pipeline/profit/overdue/
  // exception-counts) over the full load set previously re-ran on EVERY render
  // (every drawer open, every keystroke in the sidebar). useMemo recomputes them
  // only when loads actually change, so interacting with the page no longer
  // re-walks the whole dataset. Will matter more as the cockpit adds charts.
  const m = useMemo(() => {
    const overdueLoads = loadsInAgingBucket(loads, "overdue");
    // ── windowLoads: the loads whose revenue date (deliveryDate ?? createdAt)
    // falls inside the selected trailing window [today − windowDays + 1, today].
    // Built with the SAME dayNumberUTC authority the windowed KPIs use, so the
    // Zone-4 profit-engine passes below rank "top brokers/drivers/lanes in the
    // selected period" on exactly the same boundary as rev30/margin30/dso30 —
    // never a day off. Point-in-time balances (AR/unbilled/booked/aging) and the
    // deliberately-fixed thumbnails keep reading the FULL `loads` set (see below).
    const todayNum = dayNumberUTC(new Date());
    const winStart = todayNum - windowDays + 1;
    const windowLoads = loads.filter((l) => {
      if (l.status !== "Delivered") return false;
      const rd = l.deliveryDate ?? l.createdAt;
      if (!rd) return false;
      const d = new Date(rd);
      if (isNaN(d.getTime())) return false;
      const day = dayNumberUTC(d);
      return day >= winStart && day <= todayNum;
    });
    return {
      aging: arAging(loads),
      pipeline: billingPipeline(loads),
      topOverdue: topOverdueByCustomer(loads),
      arOutstanding: outstandingAR(loads),
      overdueLoads,
      // ── Zone-1 exec KPIs (P-DASH.1) — windowed, delta-vs-prior, in cents.
      // Window is operator-selectable (weekly/monthly/quarterly/annual) via windowDays;
      // sparklines use a fixed 12-week trailing series so the thumbnail always
      // spans a quarter regardless of the selected KPI window. All pure over
      // `loads`, so they ride this same memo (no extra fetch, no per-render walk).
      rev30: windowRevenue(loads, windowDays),
      margin30: windowMarginPct(loads, windowDays),
      dso30: windowDSO(loads, windowDays),
      booked: bookedForward(loads),
      revSpark: weeklySeries(loads, 12, "gross"),
      marginSpark: weeklySeries(loads, 12, "margin"),
      // ── Zone-4 profit engine (P-DASH.2): who/what produces the money. These
      // group+rank passes read windowLoads (NOT the full set) so they answer
      // "top brokers/drivers/lanes/economics IN THE SELECTED PERIOD" and follow
      // the weekly/monthly/quarterly/annual toggle alongside rev30/margin30/dso30.
      drivers: driverScorecard(windowLoads),
      brokers: topBrokers(windowLoads),
      lanes: topLanes(windowLoads),
      perCar: perCarEconomics(windowLoads),
      // ── Zone-5/6 ops + strategy (P-DASH.3). Fleet utilization needs the driver
      // roster (idle drivers who hauled nothing still appear), passed below.
      dispatch: dispatchPulse(loads),
      cycle: cycleTimeHistogram(loads),
      // New-vs-repeat now follows the toggle too (was hardcoded 30d) — the growth
      // pulse reads over the same selected window as the profit engine.
      mix: newVsRepeat(loads, windowDays),
      driverPayPending: pendingDriverPay(loads),
      // Unassigned = the SAME predicate the /dispatch tab strip + sidebar badge
      // use (dispatchViewCounts → inDispatchView "unassigned": an ACTIVE
      // Pending/InTransit load with no driver). A bare `!l.driverId` over ANY
      // status counted Delivered/Cancelled driverless loads too, so the tile and
      // the badge — same data — diverged the moment such a load existed. One
      // source of truth now keeps tile-count === badge-count.
      unassignedCount: dispatchViewCounts(loads).unassigned,
      // The "Late" card links to /dispatch, so it MUST count exactly the loads
      // /dispatch marks late (loadUrgency's dayNumberUTC predicate) — a local-
      // midnight compare here previously drifted a day from the dispatch view.
      lateCount: loads.filter((l) => loadUrgency(l) === "late").length,
      needsReviewCount: loads.filter((l) => l.needsReview).length,
      // Unbilled = Delivered but never invoiced (invoiceStatus Pending/blank).
      // Overdue is billed-and-past-due AR, NOT unbilled — exclude it here so the
      // count reconciles with pipeline.unbilled (which now folds Overdue into the
      // billed `sent` slice) and never double-counts open AR as leakage.
      unbilledCount: loads.filter(
        (l) =>
          l.status === "Delivered" &&
          !["Paid", "Sent", "Invoiced", "Overdue"].includes(l.financials?.invoiceStatus ?? "")
      ).length,
    };
  }, [loads, windowDays]);
  const {
    aging, pipeline, topOverdue, arOutstanding,
    overdueLoads, unassignedCount, lateCount, unbilledCount, needsReviewCount,
    rev30, margin30, dso30, booked, revSpark, marginSpark,
    drivers: driverRows, brokers, lanes, perCar,
    dispatch, cycle, mix, driverPayPending,
  } = m;

  // Fleet utilization depends on BOTH loads and the driver roster (idle drivers
  // who hauled nothing still appear), so it can't live in the loads-only memo —
  // memoize it separately on [loads, drivers].
  const fleet = useMemo(() => fleetUtilization(loads, drivers, 7), [loads, drivers]);

  // Drill-down openers — each resolves the exact load subset behind a figure via
  // the dashboard-metrics filters (proven to sum back to the totals). These are
  // event handlers (run on click, not per-render), so they stay outside the memo.
  const openAgingDrill = (bucket: AgingBucketKey, title: string) =>
    setDrill({ title, loads: loadsInAgingBucket(loads, bucket), amountBasis: "openBalance" });
  const openPipelineDrill = (segment: PipelineKey, label: string) =>
    setDrill({ title: `Billing · ${label}`, loads: loadsInPipeline(loads, segment), amountBasis: segment === "sent" ? "openBalance" : "invoiceFace" });
  // Broker name match uses the SAME normalized key the engine/rollup build their
  // rows with (trim, null/empty → "Unknown"), or a whitespace-padded name, an
  // unnamed load, etc. would never match the bar that represents it.
  const brokerKey = (l: Load) => (l.customerName?.trim() || "Unknown");
  const openCustomerDrill = (name: string) =>
    setDrill({
      title: `Overdue · ${name}`,
      loads: loadsInAgingBucket(loads, "overdue").filter((l) => brokerKey(l) === name),
      amountBasis: "openBalance",
    });
  // Top-Brokers is ranked BY REVENUE, so its drill must show the broker's REVENUE
  // loads (all with financials) — NOT openCustomerDrill's overdue-only subset,
  // which would mislabel "Overdue · X" and show an empty drawer for an on-time
  // top broker. The synthetic "Other (N)" aggregate has no single broker, so the
  // caller skips wiring a click for it.
  const openBrokerRevenueDrill = (name: string) =>
    setDrill({
      title: `Direct-load revenue · ${name}`,
      loads: loads.filter((l) =>
        l.financials && !isTripExecutedLoad(l) && brokerKey(l) === name
      ),
      amountBasis: "gross",
    });

  // Overdue COUNT must use the SAME 31+ day rule as the dollar amount on the same
  // card (aging.overdue) — overdueLoads is the 31+ open-invoice set, so reusing its
  // length keeps "N overdue · $X" self-consistent with the StatCard + AR-aging bar.
  const overdueCount = overdueLoads.length;

  // Zone-1 delta helpers. null → em-dash (no prior baseline). EXACTLY 0 → "flat"
  // (Minus icon), NOT an up-caret — an unchanged period must not read as a gain.
  // The rise/fall/flat marker is StatCard's `trend` prop (real Ant icons, not
  // text glyphs); fmt* carry the magnitude text only. Margin/DSO carry POINT/DAY
  // deltas.
  const trendOf = (d: number | null): "up" | "down" | "flat" | undefined =>
    d == null ? undefined : d > 0 ? "up" : d < 0 ? "down" : "flat";
  const fmtPct = (d: number | null) => (d == null ? "—" : `${Math.abs(d).toFixed(0)}%`);
  const fmtPts = (d: number | null) => (d == null ? "—" : `${Math.abs(d).toFixed(1)}pt`);
  const fmtDays = (d: number | null) => (d == null ? "—" : `${Math.abs(d).toFixed(0)}d`);
  // Direction badge color: up-good metrics (revenue/margin) are pos on a rise, neg
  // on a fall, neutral(pos-styled muted) when flat; up-bad metrics (DSO) flip — a
  // rising DSO is bad, so a positive day-delta is "neg". A 0 delta is never "neg"
  // for either (nothing changed), so it stays the calm green-ish pos token.
  const dirGood = (d: number | null): "pos" | "neg" => (d != null && d < 0 ? "neg" : "pos");
  const dirBad = (d: number | null): "pos" | "neg" => (d != null && d > 0 ? "neg" : "pos");
  // Fix-2 marks a WindowValue `lowSample` when the current window is empty/thin, so
  // its delta is statistically meaningless. In that case an emphatic red ▼ -100%
  // would scream a collapse that isn't real — a quiet/empty period is not a crash.
  // We OMIT the delta badge entirely for those tiles (pass undefined delta) so the
  // tile shows the value alone, no false alarm. Read the flag off the optional
  // field defensively (typed, no `any`) so this stays green whether or not Fix 2
  // has landed the field yet; when it's absent the badge renders exactly as before.
  const isLowSample = (w: WindowValue & { lowSample?: boolean }): boolean => w.lowSample === true;
  const deltaOrMuted = (low: boolean, badge: string): string | undefined => (low ? undefined : badge);

  // Zone-1 window noun — "Weekly/Monthly/Quarterly/Annual" reads cleaner in a
  // tight KPI label than "(365d)". Keyed off the same windowDays that drives the
  // memo (and now the Zone-4 profit engine + new-vs-repeat).
  const windowNoun =
    windowDays === 7 ? "Weekly" :
    windowDays === 90 ? "Quarterly" :
    windowDays === 365 ? "Annual" : "Monthly";

  const periodControl = (
    <div role="group" aria-label="Metric period" className="inline-flex w-full items-center rounded-md border bg-muted/40 p-0.5 sm:w-auto">
      {([
        { days: 7 as const, label: "Weekly" },
        { days: 30 as const, label: "Monthly" },
        { days: 90 as const, label: "Quarterly" },
        { days: 365 as const, label: "Annual" },
      ]).map((opt) => (
        <Button
          key={opt.days}
          type="button"
          size="sm"
          onClick={() => setWindowDays(opt.days)}
          aria-pressed={windowDays === opt.days}
          variant="ghost"
          className={cn(
            "h-8 flex-1 rounded px-2 text-xs font-medium hover:bg-transparent sm:flex-none sm:px-3",
            windowDays === opt.days ? "bg-background text-foreground shadow-xs hover:bg-background" : "text-muted-foreground hover:text-foreground"
          )}
        >
          {opt.label}
        </Button>
      ))}
    </div>
  );

  useEffect(() => {
    const checkAuth = async () => {
      const { data } = await authClient.getSession();
      if (!data) {
        router.replace("/login");
        return;
      }
    };
    checkAuth();
  }, [router]);

  return (
    <AppShell>
      <div className="min-h-screen bg-background text-foreground">
        {/* New Load + account menu now live in the shared AppShell top bar. */}
        <DrillDownDrawer
          open={drill !== null}
          onClose={() => setDrill(null)}
          title={drill?.title ?? ""}
          loads={drill?.loads ?? []}
          amountBasis={drill?.amountBasis ?? "gross"}
        />

        <div className="haulspan-page-frame">
          <div className="grid grid-cols-1 gap-4">
            <PageHeader
              title="Operations Overview"
              description="Revenue, receivables, dispatch risk, and fleet performance in one decision-ready view."
              className="mb-0"
              actions={(
                <div className="flex flex-wrap items-center gap-2">
                  {periodControl}
                  <Button variant="outline" size="sm" onClick={() => router.push(defaultOperationsHref(tripSettings))}>
                    Open {defaultOperationsHref(tripSettings) === "/trips" ? "Trips" : "Dispatch"}
                  </Button>
                </div>
              )}
            />
            {/* The selected period applies to revenue, margin and collection pace;
                outstanding AR and unbilled remain current balances. */}
            {/* Four headline metrics keep attention work immediately below. */}
            <section aria-label="Headline metrics" className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3">
              {isLoading ? (
                // Cold fetch: shimmer tiles, NEVER a real "$0.00" (trust killer).
                Array.from({ length: 4 }).map((_, i) => <KPISkeleton key={i} />)
              ) : (
              <>
              <StatCard
                label="Outstanding AR"
                value={formatUSD(arOutstanding)}
                info={DASHBOARD_HINTS.outstandingAR}
                onClick={() => setDrill({ title: "Outstanding AR", loads: resolveDrill(loads, { kind: "outstandingAR" }), amountBasis: "openBalance" })}
                hint={`View ${resolveDrill(loads, { kind: "outstandingAR" }).length} loads`}
              />
              <StatCard
                label="Unbilled"
                value={formatUSD(pipeline.unbilled)}
                info={DASHBOARD_HINTS.unbilled}
                accent={pipeline.unbilled > 0 ? "danger" : undefined}
                onClick={() => openPipelineDrill("unbilled", "Unbilled")}
                hint={`${unbilledCount} to invoice`}
              />
              <StatCard
                label={`Revenue (${windowNoun})`}
                value={formatUSD(rev30.value)}
                info={DASHBOARD_HINTS.revenue}
                // Fix-2 lowSample → omit the delta badge (no false ▼ -100% on a thin
                // window); when the flag is absent/false the badge renders as before.
                delta={deltaOrMuted(isLowSample(rev30), fmtPct(rev30.deltaPct))}
                trend={trendOf(rev30.deltaPct)}
                deltaDirection={dirGood(rev30.deltaPct)}
                sparkData={revSpark}
              />
              <StatCard
                label={`Direct-load margin % (${windowNoun})`}
                value={`${margin30.value.toFixed(1)}%`}
                accent="success"
                info={DASHBOARD_HINTS.marginPct}
                delta={deltaOrMuted(isLowSample(margin30), fmtPts(margin30.deltaPct))}
                trend={trendOf(margin30.deltaPct)}
                deltaDirection={dirGood(margin30.deltaPct)}
                sparkData={marginSpark}
              />
              </>
              )}
            </section>

            {/* ── NEEDS ATTENTION — promoted to the TOP (inverted pyramid): the
                one surface a non-data-literate owner acts on (unassigned / late /
                unbilled / overdue) is the first thing after the KPI row, not buried
                under five zones of ranked-bar analysis. */}
            <section aria-labelledby="dashboard-attention-heading">
              <h2 id="dashboard-attention-heading" className="mb-2 text-base font-semibold text-foreground">Needs Attention</h2>
              {isLoading ? (
                // Cold fetch: don't flash "0 Unassigned / 0 Overdue · $0.00",
                // which reads as a clean board when data simply hasn't loaded.
                <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-5 gap-3">
                  {Array.from({ length: 5 }).map((_, i) => (
                    <BlockSkeleton key={i} className="h-[88px]" />
                  ))}
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-5 gap-3">
                  <ExceptionCard icon={User} count={unassignedCount} label="Unassigned loads" href="/dispatch?view=unassigned&mode=table" tone="warning" />
                  <ExceptionCard icon={AlertCircle} count={lateCount} label="Late" href={dispatchQueueHref({ dateWindow: { kind: "late" } })} tone="danger" />
                  <ExceptionCard icon={DollarSign} count={unbilledCount} label="Unbilled" href={`/billing?tab=billing&f=${encodeURIComponent(JSON.stringify({ deliveredNotBilled: true }))}`} tone="info" amount={formatUSD(pipeline.unbilled)} />
                  <ExceptionCard icon={Clock} count={overdueCount} label="Overdue (31+)" href={`/billing?tab=billing&f=${encodeURIComponent(JSON.stringify({ dueDateWindow: { kind: "overdue31" } }))}`} tone="danger" amount={formatUSD(aging.overdue)} hint={DASHBOARD_HINTS.overdueException} />
                  <ExceptionCard icon={AlertCircle} count={needsReviewCount} label="Needs review" href={needsReviewDispatchHref()} tone="warning" />
                </div>
              )}
            </section>

            {/* Setup remains available after urgent operational work. It hides
                once every step is done or an admin dismisses it. */}
            <OnboardingChecklist />

            <section aria-labelledby="dashboard-context-heading" className="space-y-2">
              <h2 id="dashboard-context-heading" className="text-sm font-medium text-muted-foreground">Operating context</h2>
              <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-3">
                {isLoading ? <><KPISkeleton /><KPISkeleton /></> : <>
              <StatCard
                label={`DSO (deliv→paid) · ${windowNoun}`}
                value={`${Math.round(dso30.value)}d`}
                info={DASHBOARD_HINTS.dso}
                delta={deltaOrMuted(isLowSample(dso30), fmtDays(dso30.deltaPct))}
                trend={trendOf(dso30.deltaPct)}
                deltaDirection={dirBad(dso30.deltaPct)}
              />
              <StatCard
                label="Booked Forward"
                value={formatUSD(booked.cents)}
                info={DASHBOARD_HINTS.bookedForward}
                onClick={() => router.push("/dispatch")}
                hint={`${booked.count} in flight`}
              />
                </>}
                <ComplianceDashboardCard />
              </div>
            </section>

            {/* ── ZONE 2 — Revenue & Margin trend: the growth verdict. The shaded gap
                between Gross and Margin IS the driver-pay story. Owns its own
                query + loading state, so it renders regardless of the loads gate. */}
            <RevenueTrendChart />

            {/* ── ZONE 3 — AR command center: the daily cash motion. Aging bar +
                billing pipeline + the overdue-by-broker call list (phone + Call/Email).
                Three-up: spot the age, see the funnel, work the call list. */}
            {isLoading ? (
              <BlockSkeleton className="h-[120px]" />
            ) : (
            <ArAgingBar
              buckets={aging}
              topOverdue={topOverdue}
              onSegmentClick={openAgingDrill}
              onCustomerClick={openCustomerDrill}
            />
            )}
            {/* items-start: the Billing Pipeline card is short (~120px), the
                Overdue-by-Broker call list is long. Default grid items-stretch
                matched the pipeline to the tall sibling, leaving the pipeline card
                mostly empty whitespace. items-start lets each card size to its own
                content (the call list is also capped internally now). */}
            {isLoading ? (
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-start">
                <BlockSkeleton className="h-[160px]" />
                <BlockSkeleton className="h-[160px]" />
              </div>
            ) : (
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-start">
                <BillingPipeline pipeline={pipeline} onSegmentClick={openPipelineDrill} />
                <OverdueCallList onCustomerClick={openCustomerDrill} />
              </div>
            )}

            {/* ── DEEP ANALYSIS (Zones 4-6: Profit Engine / Fleet Pulse / Strategy)
                — collapsed by default so the glance view stays ~10 cards. Lazy-loaded:
                its recharts ranked bars never enter the route's critical bundle until
                the owner opts in. */}
            <div>
              <Button
                type="button"
                onClick={() => setShowAnalysis((v) => !v)}
                aria-expanded={showAnalysis}
                variant="outline"
                className="h-auto gap-2 rounded-md px-3.5 py-2 text-sm font-medium text-foreground hover:bg-muted/60"
              >
                <ChartLineUp className="w-4 h-4 text-muted-foreground" weight="light" />
                {showAnalysis ? "Hide analysis" : "View analysis"}
                <span className="text-xs text-muted-foreground">· profit engine, fleet, strategy</span>
                <CaretDown className={cn("w-3.5 h-3.5 text-muted-foreground transition-transform", showAnalysis && "rotate-180")} weight="bold" />
              </Button>

              {showAnalysis && (
                <div className="mt-6">
                  <DashboardAnalysis
                    windowNoun={windowNoun}
                    perCar={perCar}
                    driverRows={driverRows}
                    brokers={brokers}
                    lanes={lanes}
                    dispatch={dispatch}
                    fleet={fleet}
                    mix={mix}
                    cycle={cycle}
                    driverPayPending={driverPayPending}
                    onBrokerRevenueClick={openBrokerRevenueDrill}
                    onDispatchClick={() => router.push("/dispatch")}
                  />
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </AppShell>
  );
}
