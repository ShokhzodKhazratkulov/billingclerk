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
import { Funnel } from "@/components/kit/icons";
import type { BillingPipeline as Pipeline, PipelineKey } from "@/lib/dashboard-metrics";

/**
 * Billing pipeline — a Recharts horizontal stacked bar of delivered→invoiced→paid.
 * Unbilled is warning-fill to flag the revenue leakage; sent is info-fill; paid
 * is success-fill. Clicking a segment drills into that segment's loads. Money
 * is integer CENTS — formatUSD at the edge only.
 *
 * DARK-MODE (Phase 2b): fills are raw `var(--token)` strings so the browser
 * resolves them LIVE in the SVG — bar, legend dots, and tooltip swatches all
 * re-tint on the .dark flip with no JS. (A module-scope getComputedStyle() froze
 * them at first-import theme, so a runtime light↔dark toggle kept stale colors;
 * passing the var itself fixes it and matches ranked-bar/sparkline.)
 */

const C_UNBILLED = "var(--warning-fill, #d97706)";
const C_SENT = "var(--info-fill, #2563eb)";
const C_PAID = "var(--success-fill, #059669)";

const SEGMENTS: Array<{ key: PipelineKey; label: string; color: string }> = [
  { key: "unbilled", label: "Unbilled", color: C_UNBILLED },
  { key: "sent", label: "Sent", color: C_SENT },
  { key: "paid", label: "Paid transport", color: C_PAID },
];

function PipelineTooltip({ active, payload }: TooltipContentProps) {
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

export function BillingPipeline({
  pipeline,
  onSegmentClick,
}: {
  pipeline: Pipeline;
  /** Drill into a segment's loads when a bar segment is clicked. */
  onSegmentClick?: (segment: PipelineKey, label: string) => void;
}) {
  const total = pipeline.unbilled + pipeline.sent + pipeline.paid;

  const chartData = React.useMemo(
    () => [
      {
        name: "pipeline",
        unbilled: pipeline.unbilled,
        sent: pipeline.sent,
        paid: pipeline.paid,
      },
    ],
    [pipeline]
  );

  return (
    <Card className="gap-0 p-6">
      <div className="flex items-start justify-between gap-6 mb-6">
        <div>
          <span className="flex items-center gap-1 mb-2">
            <p className="text-xs font-medium text-muted-foreground">Billing Pipeline</p>
            <InfoHint what={DASHBOARD_HINTS.billingPipeline.what} why={DASHBOARD_HINTS.billingPipeline.why} label="Billing Pipeline" />
          </span>
          <p className="money-display text-2xl text-foreground tracking-tight">{formatUSD(total)}</p>
        </div>
      </div>

      {total <= 0 ? (
        <EmptyState
          icon={Funnel}
          title="No revenue in pipeline"
          description="Delivered loads flow from unbilled to paid here."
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
                <Tooltip content={PipelineTooltip} cursor={{ fill: "var(--muted)", opacity: 0.4 }} />
                {SEGMENTS.map((seg) => (
                  <Bar
                    key={seg.key}
                    dataKey={seg.key}
                    stackId="pipe"
                    fill={seg.color}
                    radius={0}
                    isAnimationActive={false}
                    onClick={() => onSegmentClick?.(seg.key, seg.label)}
                    className={onSegmentClick ? "cursor-pointer" : undefined}
                  >
                    <Cell />
                  </Bar>
                ))}
              </BarChart>
            </ResponsiveContainer>
          </div>

          <div className="mt-4 grid grid-cols-1 sm:grid-cols-3 gap-3">
            {SEGMENTS.map((seg) => (
              <button
                key={seg.key}
                type="button"
                onClick={onSegmentClick ? () => onSegmentClick(seg.key, seg.label) : undefined}
                className={[
                  "flex items-center gap-2 rounded-md -mx-1.5 px-1.5 py-1 w-full text-left",
                  onSegmentClick ? "cursor-pointer hover:bg-muted/60 transition-colors" : "cursor-default",
                ].join(" ")}
              >
                <span className="size-2.5 rounded-full shrink-0" style={{ backgroundColor: seg.color }} />
                <div className="min-w-0">
                  <p className="text-xs text-muted-foreground leading-none">{seg.label}</p>
                  <p className="text-sm font-medium text-foreground tabular-nums mt-1">{formatUSD(pipeline[seg.key])}</p>
                </div>
              </button>
            ))}
          </div>
        </>
      )}
    </Card>
  );
}
