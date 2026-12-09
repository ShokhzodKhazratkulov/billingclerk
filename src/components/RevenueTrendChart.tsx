"use client";

import * as React from "react";
import { useQuery } from "@tanstack/react-query";
import { useTheme } from "next-themes";
import {
  ResponsiveContainer,
  AreaChart,
  Area,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  type TooltipContentProps,
} from "recharts";
import { TrendUp, WarningCircle, ChartLine, ArrowClockwise } from "@/components/kit/icons";
import { Card } from "@/components/kit/card";
import { Button } from "@/components/kit/button";
import { InfoHint } from "@/components/kit/info-hint";
import { ChartLoadingState } from "@/components/kit/query-state";
import { DASHBOARD_HINTS } from "@/lib/dashboard-hints";
import { revenueAnalyticsKey } from "@/lib/hooks/operational-analytics-keys";

// ─── Types ───
// The API returns dollar amounts (note the field names end in "Dollars", not
// cents). We therefore format with a plain USD Intl formatter here — NOT
// formatUSD() from money.ts, which expects integer cents.
interface RevenuePoint {
  week: string;
  grossDollars: number;
  netDollars: number | null;
  contributionComplete: boolean;
  incompleteTripCount: number;
}

interface RevenueResponse {
  series: RevenuePoint[];
  coverage: {
    directLoadCount: number;
    tripCount: number;
    confirmedTripCount: number;
    incompleteTripCount: number;
    contributionComplete: boolean;
  };
}

// Series colors are read from the CSS token vars at runtime so the chart tracks
// the theme (incl. dark mode). GROSS = --chart-1 (blue), NET = --chart-4 (violet)
// — NET must NOT be emerald, which is reserved as the success semantic. Hex
// fallbacks cover SSR / an empty var.
function cssVar(name: string, fallback: string): string {
  if (typeof window === "undefined") return fallback;
  const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return v || fallback;
}

interface SeriesColors {
  gross: string;
  net: string;
}
// Colors must be READ INSIDE the component and re-read when the theme flips —
// a module-scope getComputedStyle() freezes the light-theme values at first
// import, so after a dark toggle the chart line colors would be wrong. Keyed on
// resolvedTheme so the memo recomputes exactly when the .dark class changes.
function useSeriesColors(): SeriesColors {
  const { resolvedTheme } = useTheme();
  return React.useMemo(() => {
    // The .dark class is on <html> by the time this fires, so getComputedStyle
    // reads the active theme's token values. Fallbacks follow the theme too, so
    // a CSS-var miss can never paint light hexes onto a dark chart.
    const dark = resolvedTheme === "dark";
    return {
      gross: cssVar("--chart-1", dark ? "#3b82f6" : "#2563eb"), // blue
      net: cssVar("--chart-4", dark ? "#8b5cf6" : "#7c3aed"), // violet (NOT emerald — that's success)
    };
  }, [resolvedTheme]);
}

const usd = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  maximumFractionDigits: 0,
});

const usdPrecise = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  maximumFractionDigits: 2,
});

async function fetchRevenue(): Promise<RevenueResponse> {
  const res = await fetch("/api/analytics/revenue");
  // fetch only rejects on a network error — an HTTP 4xx/5xx is a RESOLVED
  // response. Without this check a failed request would render as an empty
  // chart (the silent-failure class). Throw so useQuery surfaces isError.
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body.error || `Revenue request failed (${res.status})`);
  }
  // The endpoint returns { series: RevenuePoint[] } (route.ts), not a bare array.
  const body = await res.json().catch(() => ({}));
  if (!Array.isArray(body?.series) || !body?.coverage) {
    throw new Error("Revenue response was malformed.");
  }
  return body as RevenueResponse;
}

/** Month-over-month % change: the latest month's gross vs the prior month's
 *  (each series point is one calendar month, per the API's MONTHS=12 window).
 *  The badge labels this "vs last month". Returns null (badge hidden) when:
 *   - fewer than 2 points, or the prior month was 0 (no defined base), or
 *   - the latest bucket is the IN-PROGRESS current month with only a sliver of
 *     its revenue booked so far (< 15% of the prior full month). A month that's
 *     one day old always looks like a ~-100% collapse against a full prior month;
 *     that's a calendar artifact, not a real drop, so we suppress the alarming
 *     "-100.0% vs last month" rather than fabricate a crash signal. (Mirrors the
 *     lowSample guard on the Zone-1 KPI tiles — never scream a false collapse.) */
function grossDeltaPct(series: RevenuePoint[]): number | null {
  if (series.length < 2) return null;
  const prev = series[series.length - 2]?.grossDollars ?? 0;
  const cur = series[series.length - 1]?.grossDollars ?? 0;
  if (prev === 0) return null;
  // In-progress current month barely started → the -100%-shaped artifact. Hide it.
  if (cur < prev * 0.15) return null;
  return ((cur - prev) / prev) * 100;
}

// ─── Shared shell so loading / empty / error / chart all share one card ───
function ChartCard({ delta, colors, children }: { delta?: number | null; colors: SeriesColors; children: React.ReactNode }) {
  return (
    <Card className="gap-0 p-6">
      <div className="flex items-center gap-3 mb-6">
        <div className="size-8 rounded-md bg-info-bg text-info flex items-center justify-center border">
          <ChartLine className="w-4 h-4" weight="light" />
        </div>
        <div className="flex-1">
          <p className="mb-1.5 inline-flex items-center gap-2 text-sm font-semibold text-primary">Revenue &amp; Contribution <span className="font-medium text-muted-foreground">· last 12 months</span><InfoHint what={DASHBOARD_HINTS.revenueTrend.what} why={DASHBOARD_HINTS.revenueTrend.why} label="Revenue &amp; Contribution" /></p>
          <div className="flex items-center gap-4">
            <span className="flex items-center gap-2 text-sm font-medium text-muted-foreground">
              <span className="w-2 h-2 rounded-full" style={{ backgroundColor: colors.gross }} /> Gross
            </span>
            <span className="flex items-center gap-2 text-sm font-medium text-muted-foreground">
              <span className="w-2 h-2 rounded-full" style={{ backgroundColor: colors.net }} /> Contribution
            </span>
          </div>
        </div>
        {delta != null && (
          <span
            className={`text-xs font-medium tabular-nums ${delta >= 0 ? "text-money-pos" : "text-money-neg"}`}
          >
            {delta >= 0 ? "+" : ""}
            {delta.toFixed(1)}% vs last month
          </span>
        )}
      </div>
      {children}
    </Card>
  );
}

// ─── Tooltip styled to match the card aesthetic ───
function RevenueTooltip({ active, payload, label, colors }: TooltipContentProps & { colors: SeriesColors }) {
  if (!active || !payload || payload.length === 0) return null;
  const gross = payload.find((p) => p.dataKey === "grossDollars")?.value ?? 0;
  const net = payload.find((p) => p.dataKey === "netDollars")?.value;
  return (
    <div className="bg-card/95 backdrop-blur border rounded-lg shadow-xl px-4 py-3">
      <p className="text-xs font-medium text-muted-foreground mb-2">{label}</p>
      <div className="space-y-1.5">
        <div className="flex items-center justify-between gap-6">
          <span className="flex items-center gap-2 text-sm font-medium text-muted-foreground">
            <span className="w-2 h-2 rounded-full" style={{ backgroundColor: colors.gross }} /> Gross
          </span>
          <span className="text-sm font-semibold tabular-nums text-foreground">
            {usdPrecise.format(Number(gross))}
          </span>
        </div>
        <div className="flex items-center justify-between gap-6">
          <span className="flex items-center gap-2 text-sm font-medium text-muted-foreground">
            <span className="w-2 h-2 rounded-full" style={{ backgroundColor: colors.net }} /> Contribution
          </span>
          <span className="text-sm font-semibold tabular-nums text-foreground">
            {net == null ? "Awaiting confirmed Trip pay" : usdPrecise.format(Number(net))}
          </span>
        </div>
      </div>
    </div>
  );
}

export default function RevenueTrendChart() {
  const { data, isLoading, isError, error, refetch, isFetching } = useQuery({
    queryKey: revenueAnalyticsKey,
    queryFn: fetchRevenue,
  });
  // Read from tokens inside the component so a theme flip re-colors the lines.
  const colors = useSeriesColors();

  // ── Loading ──
  if (isLoading) {
    return (
      <ChartCard colors={colors}>
        <ChartLoadingState label="Computing revenue trend…" />
      </ChartCard>
    );
  }

  // ── Error (never silent) ──
  if (isError) {
    return (
      <ChartCard colors={colors}>
        <div className="h-[280px] w-full rounded-lg bg-danger-bg border border-danger flex flex-col items-center justify-center text-center px-6">
          <WarningCircle className="w-8 h-8 text-danger mb-3" weight="light" />
          <p className="text-sm font-semibold text-foreground">Couldn’t load revenue</p>
          <p className="text-xs text-muted-foreground mt-1 max-w-xs">
            {(error as Error)?.message || "An unexpected error occurred."}
          </p>
          <Button
            onClick={() => refetch()}
            className="mt-4 h-auto gap-2 rounded-md bg-foreground px-4 py-2.5 text-xs text-background hover:bg-foreground/90 hover:opacity-90 active:scale-[0.98]"
          >
            <ArrowClockwise className="w-3.5 h-3.5" weight="bold" /> Retry
          </Button>
        </div>
      </ChartCard>
    );
  }

  // ── Empty ──
  if (!data || data.series.length === 0) {
    return (
      <ChartCard colors={colors}>
        <div className="h-[280px] w-full rounded-lg bg-muted/40 border flex flex-col items-center justify-center text-center px-6">
          <TrendUp className="w-8 h-8 text-muted-foreground mb-3" weight="light" />
          <p className="text-sm font-semibold text-foreground">No revenue yet</p>
          <p className="text-xs font-medium text-muted-foreground mt-2">
            Invoiced loads will chart here
          </p>
        </div>
      </ChartCard>
    );
  }

  const delta = grossDeltaPct(data.series);

  // ── Chart ──
  return (
    <ChartCard delta={delta} colors={colors}>
      <div className="relative h-[280px] w-full">
        {isFetching && (
          <span className="absolute top-0 right-0 text-xs font-medium text-muted-foreground">
            Refreshing…
          </span>
        )}
        <ResponsiveContainer width="100%" height="100%">
          <AreaChart data={data.series} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
            <defs>
              <linearGradient id="revGross" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor={colors.gross} stopOpacity={0.18} />
                <stop offset="100%" stopColor={colors.gross} stopOpacity={0} />
              </linearGradient>
              <linearGradient id="revNet" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor={colors.net} stopOpacity={0.18} />
                <stop offset="100%" stopColor={colors.net} stopOpacity={0} />
              </linearGradient>
            </defs>
            <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" vertical={false} />
            <XAxis
              dataKey="week"
              tickLine={false}
              axisLine={false}
              tick={{ fontSize: 11, fontWeight: 500, fill: "var(--muted-foreground)", letterSpacing: "0.02em" }}
              dy={8}
            />
            <YAxis
              tickLine={false}
              axisLine={false}
              width={64}
              tick={{ fontSize: 11, fontWeight: 500, fill: "var(--muted-foreground)" }}
              tickFormatter={(v: number) => usd.format(v)}
            />
            <Tooltip content={(props) => <RevenueTooltip {...props} colors={colors} />} cursor={{ stroke: "var(--border-strong)", strokeWidth: 1 }} />
            <Area
              type="monotone"
              dataKey="grossDollars"
              name="Gross"
              stroke={colors.gross}
              strokeWidth={2.5}
              fill="url(#revGross)"
              dot={false}
              activeDot={{ r: 4, strokeWidth: 2, stroke: "var(--card)" }}
            />
            <Area
              type="monotone"
              dataKey="netDollars"
              name="Contribution"
              stroke={colors.net}
              strokeWidth={2.5}
              fill="url(#revNet)"
              dot={false}
              activeDot={{ r: 4, strokeWidth: 2, stroke: "var(--card)" }}
            />
          </AreaChart>
        </ResponsiveContainer>
      </div>
      {!data.coverage.contributionComplete && (
        <p className="mt-3 text-xs text-warning" role="status">
          Contribution is unavailable for {data.coverage.incompleteTripCount} completed Trip
          {data.coverage.incompleteTripCount === 1 ? "" : "s"} until driver pay is confirmed.
          Gross revenue remains exact.
        </p>
      )}
    </ChartCard>
  );
}
