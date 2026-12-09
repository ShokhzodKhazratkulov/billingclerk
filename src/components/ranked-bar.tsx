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
import { formatUSD } from "@/lib/money";

/**
 * RankedBar (P-DASH.2) — the cockpit's workhorse chart: a horizontal ranked
 * bar list (driver scorecard, top brokers, top lanes, $/car-by-broker). One
 * component, many bindings — ranking is how an owner reads "who's biggest / who's
 * the laggard". Values are integer CENTS; formatted with formatUSD at the edge.
 *
 * Its own module so the dashboard can next/dynamic-import it (ssr:false) and keep
 * recharts out of the route's critical bundle — the PR-#38 lazy-load pattern.
 *
 * A row may carry `flag: true` (e.g. a broker over the concentration threshold) →
 * rendered in the danger color. Clicking a bar fires onRowClick(row.id).
 */
export interface RankedRow {
  id: string;
  label: string;
  /** The magnitude that sets the bar length (cents, or any positive number). */
  value: number;
  /** Optional secondary line under the label (e.g. "12 loads · 34% margin"). */
  sub?: string;
  /** Danger highlight (e.g. broker concentration > 30%). */
  flag?: boolean;
}

function BarTooltip({ active, payload, valueLabel, format }: TooltipContentProps & { valueLabel: string; format: (n: number) => string }) {
  if (!active || !payload || payload.length === 0) return null;
  const row = payload[0]?.payload as RankedRow | undefined;
  if (!row) return null;
  return (
    <div className="bg-card/95 backdrop-blur border rounded-lg shadow-xl px-4 py-3 space-y-1">
      <p className="text-xs font-medium text-foreground">{row.label}</p>
      <p className="text-sm font-semibold tabular-nums text-foreground">
        {valueLabel}: {format(row.value)}
      </p>
      {row.sub && <p className="text-xs text-muted-foreground">{row.sub}</p>}
    </div>
  );
}

export default function RankedBar({
  rows,
  valueLabel = "Value",
  format = formatUSD,
  onRowClick,
  height,
}: {
  rows: RankedRow[];
  /** Tooltip caption for the value (e.g. "Margin", "Revenue"). */
  valueLabel?: string;
  /** Edge formatter for the value (default formatUSD for cents). */
  format?: (n: number) => string;
  onRowClick?: (id: string) => void;
  /** Override the computed height (default scales with row count). */
  height?: number;
}) {
  if (!rows || rows.length === 0) {
    return <p className="text-xs text-muted-foreground py-8 text-center">No data yet.</p>;
  }
  // ~38px per row keeps bars readable; cap so a long list doesn't sprawl.
  const h = height ?? Math.min(rows.length * 40 + 8, 360);

  return (
    <div style={{ height: h }} className="w-full">
      <ResponsiveContainer width="100%" height="100%">
        <BarChart layout="vertical" data={rows} margin={{ top: 0, right: 16, left: 0, bottom: 0 }} barCategoryGap={6}>
          {/* Floor the domain at 1 so a lone tiny value (or an all-zero set) never
              auto-scales to paint a full-width bar — bar length stays truthful. */}
          <XAxis type="number" hide domain={[0, (max: number) => Math.max(max, 1)]} />
          <YAxis
            type="category"
            dataKey="label"
            width={130}
            tick={{ fontSize: 12, fill: "var(--muted-foreground)" }}
            tickLine={false}
            axisLine={false}
          />
          <Tooltip
            content={(p) => <BarTooltip {...(p as TooltipContentProps)} valueLabel={valueLabel} format={format} />}
            cursor={{ fill: "var(--muted)", opacity: 0.4 }}
          />
          <Bar
            dataKey="value"
            radius={[0, 4, 4, 0]}
            isAnimationActive={false}
            onClick={(d: { id?: string }) => {
              // recharts types the click payload loosely; our datum carries id.
              if (d?.id) onRowClick?.(d.id);
            }}
            className={onRowClick ? "cursor-pointer" : undefined}
          >
            {rows.map((r) => (
              <Cell key={r.id} fill={r.flag ? "var(--danger-fill, #dc2626)" : "var(--primary, #2563eb)"} />
            ))}
          </Bar>
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}
