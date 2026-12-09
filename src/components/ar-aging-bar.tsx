"use client";

import * as React from "react";
import {
  ResponsiveContainer,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  Tooltip,
  Cell,
  type TooltipContentProps,
} from "recharts";
import { Card } from "@/components/kit/card";
import { InfoHint } from "@/components/kit/info-hint";
import { DASHBOARD_HINTS } from "@/lib/dashboard-hints";
import { EmptyState } from "@/components/empty-state";
import { formatUSD } from "@/lib/money";
import { Receipt } from "@/components/kit/icons";
import type { AgingBuckets, OverdueCustomer, AgingBucketKey } from "@/lib/dashboard-metrics";
import { AGING_BUCKETS } from "@/lib/aging-colors";

/**
 * AR-aging keystone, now a Recharts horizontal stacked bar (layout="vertical"):
 * one bar with four stacked segments (Current / 31-60 / 61-90 / 90+), each width
 * proportional to its cents. Clicking a segment drills into that bucket's loads.
 * Money is integer CENTS — formatUSD at the edge only.
 *
 * DARK-MODE (Phase 2b): segment fills are raw `var(--token)` strings, NOT
 * getComputedStyle()-resolved hexes. Recharts writes them straight into the SVG
 * `fill`/inline-style, where the browser resolves the CSS var LIVE — so the bar,
 * legend dots, and tooltip swatches all re-tint the instant the .dark class
 * flips, with zero JS. (An earlier module-scope getComputedStyle() froze these
 * at first-import theme: toggling light↔dark left stale colors. Passing the var
 * itself is the fix and matches ranked-bar/sparkline.)
 *
 * Colors come from lib/aging-colors.ts (the shared bucket palette) — this
 * component owns the "Current"/"31–60"/etc. LONG labels + the drill-down key
 * mapping, but the fills themselves are the ONE shared source so this bar and
 * the Customers/AR "Aging" column read as one system.
 */

type BucketKey = "current" | "d31_60" | "d61_90" | "d90plus";
const LONG_LABELS: Record<BucketKey, string> = {
  current: "Current",
  d31_60: "31–60",
  d61_90: "61–90",
  d90plus: "90+",
};
const SEGMENTS: Array<{ key: BucketKey; drill: AgingBucketKey; label: string; color: string }> =
  AGING_BUCKETS.map((b) => ({ key: b.key, drill: b.key, label: LONG_LABELS[b.key], color: b.color }));

function AgingTooltip({ active, payload }: TooltipContentProps) {
  if (!active || !payload || payload.length === 0) return null;
  return (
    <div className="bg-card/95 backdrop-blur border rounded-lg shadow-xl px-4 py-3 space-y-1.5">
      {payload.map((p) => {
        const seg = SEGMENTS.find((s) => s.key === p.dataKey);
        if (!seg || !p.value) return null;
        return (
          <div key={seg.key} className="flex items-center justify-between gap-6">
            <span className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
              <span className="w-2 h-2 rounded-full" style={{ backgroundColor: seg.color }} />
              {seg.label}
            </span>
            <span className="text-sm font-semibold tabular-nums text-foreground">
              {formatUSD(Number(p.value))}
            </span>
          </div>
        );
      })}
    </div>
  );
}

export function ArAgingBar({
  buckets,
  topOverdue,
  onSegmentClick,
  onCustomerClick,
}: {
  buckets: AgingBuckets;
  topOverdue: OverdueCustomer[];
  /** Drill into a bucket's loads when a bar segment is clicked. */
  onSegmentClick?: (bucket: AgingBucketKey, label: string) => void;
  /** Drill into a customer's overdue loads when a top-overdue row is clicked. */
  onCustomerClick?: (name: string) => void;
}) {
  const total = buckets.total;

  // One stacked datum: a single horizontal bar carrying all four buckets.
  // No manual useMemo — React Compiler memoizes this itself (a hand-written
  // useMemo here is one it can't preserve, which downgrades the whole component).
  const chartData = [
    {
      name: "AR",
      current: buckets.current,
      d31_60: buckets.d31_60,
      d61_90: buckets.d61_90,
      d90plus: buckets.d90plus,
    },
  ];

  return (
    <Card className="gap-0 p-6">
      <div className="flex items-start justify-between gap-6 mb-6">
        <div>
          <span className="flex items-center gap-1 mb-2">
            <p className="text-xs font-medium text-muted-foreground">Total Outstanding</p>
            <InfoHint what={DASHBOARD_HINTS.arAging.what} why={DASHBOARD_HINTS.arAging.why} label="AR Aging" />
          </span>
          <p className="money-display text-2xl text-foreground tracking-tight">{formatUSD(total)}</p>
        </div>
        <div className="text-right">
          <p className="text-xs font-medium text-muted-foreground mb-2">Overdue (31+)</p>
          <p className="money-display text-2xl text-danger tracking-tight">{formatUSD(buckets.overdue)}</p>
        </div>
      </div>

      {total <= 0 ? (
        <EmptyState
          icon={Receipt}
          title="No outstanding AR"
          description="Open invoices will age into buckets here."
        />
      ) : (
        <>
          <div className="h-12 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart
                layout="vertical"
                data={chartData}
                margin={{ top: 0, right: 0, left: 0, bottom: 0 }}
                barCategoryGap={0}
              >
                <XAxis type="number" hide />
                <YAxis type="category" dataKey="name" hide />
                <Tooltip content={AgingTooltip} cursor={{ fill: "var(--muted)", opacity: 0.4 }} />
                {SEGMENTS.map((seg) => (
                  <Bar
                    key={seg.key}
                    dataKey={seg.key}
                    stackId="ar"
                    fill={seg.color}
                    radius={0}
                    isAnimationActive={false}
                    onClick={() => onSegmentClick?.(seg.drill, `AR ${seg.label}`)}
                    className={onSegmentClick ? "cursor-pointer" : undefined}
                  >
                    <Cell />
                  </Bar>
                ))}
              </BarChart>
            </ResponsiveContainer>
          </div>

          <div className="mt-4 grid grid-cols-2 sm:grid-cols-4 gap-3">
            {SEGMENTS.map((seg) => (
              <button
                key={seg.key}
                type="button"
                onClick={onSegmentClick ? () => onSegmentClick(seg.drill, `AR ${seg.label}`) : undefined}
                className={cnLegend(!!onSegmentClick)}
              >
                <span className="size-2.5 rounded-full shrink-0" style={{ backgroundColor: seg.color }} />
                <div className="min-w-0 text-left">
                  <p className="text-xs text-muted-foreground leading-none">{seg.label}</p>
                  <p className="text-sm font-medium text-foreground tabular-nums mt-1">{formatUSD(buckets[seg.key])}</p>
                </div>
              </button>
            ))}
          </div>

          {topOverdue.length > 0 && (
            <div className="mt-6 pt-5 border-t">
              <p className="text-xs font-medium text-muted-foreground mb-3">Top overdue by customer</p>
              <ul className="space-y-2.5">
                {topOverdue.map((c) => (
                  <li key={c.name}>
                    <button
                      type="button"
                      onClick={onCustomerClick ? () => onCustomerClick(c.name) : undefined}
                      className={cnRow(!!onCustomerClick)}
                    >
                      <span className="text-sm text-foreground truncate">{c.name}</span>
                      <span className="flex items-center gap-3 shrink-0">
                        <span className="text-sm font-medium text-foreground tabular-nums">{formatUSD(c.cents)}</span>
                        <span className="text-xs text-muted-foreground tabular-nums w-10 text-right">{c.days}d</span>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </>
      )}
    </Card>
  );
}

// Small style helpers so the clickable affordance (cursor + hover) only applies
// when a handler is wired.
function cnLegend(clickable: boolean): string {
  return [
    "flex items-center gap-2 rounded-md -mx-1.5 px-1.5 py-1 w-full",
    clickable
      ? "cursor-pointer hover:bg-muted/60 transition-colors"
      : "cursor-default",
  ].join(" ");
}
function cnRow(clickable: boolean): string {
  return [
    "flex items-center justify-between gap-3 w-full rounded-md -mx-1.5 px-1.5 py-1",
    clickable
      ? "cursor-pointer hover:bg-muted/60 transition-colors"
      : "cursor-default",
  ].join(" ");
}
