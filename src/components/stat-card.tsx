import * as React from "react";
import dynamic from "next/dynamic";
import { CaretDown, CaretRight, CaretUp, Minus } from "@/components/kit/icons";
import { cn } from "@/lib/utils";
import { Card } from "@/components/kit/card";
import { InfoHint } from "@/components/kit/info-hint";
import type { Hint } from "@/lib/dashboard-hints";

// PERF: lazy-load the sparkline so recharts stays out of the dashboard route's
// critical bundle — the PR-#38 pattern. A tile with no sparkData pays nothing.
const Sparkline = dynamic(() => import("@/components/sparkline"), {
  ssr: false,
  loading: () => <div style={{ height: 32 }} aria-hidden />,
});

/**
 * StatCard — a single KPI tile. A semantic, high-contrast label and large
 * tabular value establish the same scan order across every dashboard zone; an
 * optional colored delta badge ("+8% vs last mo"), an optional accent (danger for
 * an overdue figure), and an optional sparkline (Zone-1 trend-in-a-thumbnail).
 * Reusable across the dashboard KPI row.
 */
export function StatCard({
  label,
  value,
  delta,
  deltaDirection,
  trend,
  accent,
  onClick,
  hint,
  sparkData,
  sparkTone,
  info,
}: {
  label: string;
  value: string;
  delta?: string;
  deltaDirection?: "pos" | "neg";
  /** Rise/fall/flat of the underlying metric — rendered as a proper icon
   *  (CaretUp/CaretDown/Minus) before the delta text. Separate from
   *  deltaDirection, which is good/bad COLOR (a rising DSO is "up" but "neg"). */
  trend?: "up" | "down" | "flat";
  accent?: "danger" | "warning" | "success" | "info";
  /** When set, the tile becomes a clickable drill-down trigger. */
  onClick?: () => void;
  /** Visible metric basis, period or drill-down explanation. */
  hint?: string;
  /** Optional trend series (oldest→newest) rendered as a sparkline under the
   *  value. <2 points renders nothing. */
  sparkData?: number[];
  /** Force the sparkline color; omit to auto-pick from the trend slope. */
  sparkTone?: "pos" | "neg" | "muted";
  /** Optional plain-English { what, why } explanation shown via an ⓘ popover
   *  next to the label — helps a non-data-literate owner read the tile. */
  info?: Hint;
}) {
  const labelTone =
    accent === "danger"
      ? "text-danger"
      : accent === "warning"
        ? "text-warning"
        : accent === "success"
          ? "text-success"
          : "text-muted-foreground";

  return (
    <Card
      onClick={onClick ? (event) => {
        // React portal events bubble through their component ancestors even
        // though the modal lives outside this card in the DOM. Only a real
        // click inside the tile should open its drill-down.
        if (event.currentTarget.contains(event.target as Node)) onClick();
      } : undefined}
      className={cn(
        "gap-0 p-4 group/stat shadow-none",
        onClick &&
          "cursor-pointer hover:border-primary hover:bg-surface-header transition-colors"
      )}
    >
      {/* Keep labels and full values readable without reserving empty chart space. */}
      <div className="mb-1 flex items-start justify-between gap-2">
        <p
          className={cn(
            "flex items-center gap-2 [font-family:var(--font-haulspan-display)] text-xs font-medium leading-5",
            labelTone
          )}
        >
          {label}
          {info && <InfoHint what={info.what} why={info.why} label={label} className="shrink-0" />}
        </p>
        {/* The caret identifies a supported drill-down; metric context below
            remains readable whether or not the tile is interactive. */}
        <span className="flex shrink-0 items-center text-muted-foreground transition-colors group-hover/stat:text-primary">
          {onClick && <CaretRight weight="bold" aria-hidden="true" />}
        </span>
      </div>

      <div className="min-w-0">
        <span
          className={cn(
            // Step down one size below sm so a 6-figure total fits a narrow mobile
            // tile instead of truncating mid-number (an unreadable "$212,59…").
            "money-display block break-words text-xl tracking-tight",
            accent === "danger"
              ? "text-danger"
              : accent === "warning"
                ? "text-warning"
                : "text-foreground"
          )}
        >
          {value}
        </span>
        {delta && (
          <span
            className={cn(
              "mt-1 flex items-center gap-2 text-sm font-semibold tabular-nums",
              deltaDirection === "neg" ? "text-money-neg" : "text-money-pos"
            )}
          >
            {trend === "up" && <CaretUp className="w-3 h-3" weight="bold" aria-hidden />}
            {trend === "down" && <CaretDown className="w-3 h-3" weight="bold" aria-hidden />}
            {trend === "flat" && <Minus className="w-3 h-3" weight="bold" aria-hidden />}
            {delta}
          </span>
        )}
      </div>
      {hint && <p className="mt-1 text-xs leading-5 text-muted-foreground">{hint}</p>}
      {sparkData && sparkData.length >= 2 && (
        <div className="mt-2"><Sparkline data={sparkData} tone={sparkTone} /></div>
      )}
    </Card>
  );
}
