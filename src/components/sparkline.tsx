"use client";

import * as React from "react";
import { ResponsiveContainer, LineChart, Line, YAxis } from "recharts";

/**
 * Sparkline — a tiny axis-less Recharts <LineChart> for a KPI tile (P-DASH.1).
 * Trend-in-a-thumbnail: the slope IS the signal, no gridlines/labels/tooltip.
 * Color follows the trend direction by default (last ≥ first → positive token,
 * else negative) so the eye reads up-good at a glance; pass `tone` to force it
 * (DSO is up-bad, so it forces "neg" on a rise).
 *
 * This is its own module so the dashboard page can next/dynamic-import it (ssr:
 * false) and keep recharts out of the route's critical bundle — the PR-#38
 * lazy-load pattern the whole cockpit follows so charts never re-bloat first paint.
 */
export default function Sparkline({
  data,
  tone,
  height = 32,
}: {
  /** The series, oldest → newest. Fewer than 2 points renders nothing. */
  data: number[];
  /** Force the line color; omit to auto-pick from the trend (last vs first). */
  tone?: "pos" | "neg" | "muted";
  height?: number;
}) {
  if (!data || data.length < 2) return <div style={{ height }} aria-hidden />;

  const first = data[0];
  const last = data[data.length - 1];
  const dir: "pos" | "neg" | "muted" = tone ?? (last >= first ? "pos" : "neg");
  const color =
    dir === "pos" ? "var(--money-pos, #16a34a)" :
    dir === "neg" ? "var(--money-neg, #dc2626)" :
    "var(--muted-foreground, #71717a)";

  const series = data.map((v, i) => ({ i, v }));

  return (
    <div style={{ height }} className="w-full">
      <ResponsiveContainer width="100%" height="100%">
        <LineChart data={series} margin={{ top: 4, right: 0, bottom: 4, left: 0 }}>
          {/* A padded domain so the line never clips the top/bottom edge. */}
          <YAxis hide domain={["dataMin", "dataMax"]} />
          <Line
            type="monotone"
            dataKey="v"
            stroke={color}
            strokeWidth={1.75}
            dot={false}
            isAnimationActive={false}
          />
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}
