"use client";

/**
 * The loading / error / empty triad every data surface needs, in one place.
 * Extracted from the bespoke per-page spinners (dispatch-board's animate-spin
 * ring) and the "No Billing Records Found" dashed-Card pattern in
 * billing-view.tsx so every table gets the same enterprise-grade states
 * instead of a fresh one-off each time a new section ships.
 *
 * Usage at render level only — these don't own fetch/query logic, callers wire
 * their own useQuery's `isLoading` / `error` / `refetch`.
 */
import * as React from "react";
import { Warning } from "@/components/kit/icons";
import { cn } from "@/lib/utils";
import { Card } from "@/components/kit/card";
import { Button } from "@/components/kit/button";

// ─── TABLE SKELETON ───

/**
 * A table-shaped shimmer — muted bars of varying width in a grid, no spinner.
 * Widths are derived deterministically from row/col index (not Math.random())
 * so the skeleton doesn't reflow/jitter between renders while still reading as
 * organic rather than uniform brick rows.
 */
export function TableSkeleton({
  rows = 8,
  cols = 6,
  className,
}: {
  rows?: number;
  cols?: number;
  className?: string;
}) {
  // Cheap deterministic "randomness": cycles a few widths per column so no two
  // adjacent cells in a row look identical, without needing real randomness.
  const widths = ["w-3/4", "w-1/2", "w-5/6", "w-2/3", "w-1/3"];
  return (
    <div
      role="status"
      aria-label="Loading data"
      className={cn("w-full animate-pulse", className)}
    >
      {/* Header bar */}
      <div className="flex items-center gap-4 border-b px-4 py-3">
        {Array.from({ length: cols }).map((_, c) => (
          <div key={c} className="h-3 flex-1 rounded bg-muted" />
        ))}
      </div>
      {/* Body rows */}
      {Array.from({ length: rows }).map((_, r) => (
        <div key={r} className="flex items-center gap-4 border-b px-4 py-3.5 last:border-0">
          {Array.from({ length: cols }).map((_, c) => (
            <div
              key={c}
              className={cn("h-3.5 flex-1 rounded bg-muted/70", widths[(r + c) % widths.length])}
            />
          ))}
        </div>
      ))}
    </div>
  );
}

// ─── KPI SKELETON ───

/**
 * A single KPI-tile-shaped shimmer: label bar + big value bar. Rendered in the
 * exact StatCard footprint (border rounded-xl card) so a cold-fetch dashboard
 * shows a shimmering tile grid — NEVER a real "$0.00", which reads as "the
 * company earned nothing" (a trust killer). `count` fills a whole tile row.
 * Reuses the same animate-pulse + bg-muted shimmer language as TableSkeleton.
 */
export function KPISkeleton({ className }: { className?: string }) {
  return (
    <div
      role="status"
      aria-label="Loading metric"
      className={cn(
        "animate-pulse rounded-xl border bg-card p-5 flex flex-col gap-4",
        className
      )}
    >
      <div className="h-3 w-1/2 rounded bg-muted" />
      <div className="h-7 w-3/4 rounded bg-muted/70" />
      <div className="h-2.5 w-1/3 rounded bg-muted/50" />
    </div>
  );
}

/**
 * A grid of KPISkeletons matching the dashboard's exec-KPI row layout. `count`
 * defaults to 6 (the six exec tiles). Callers wrap it in the same responsive
 * grid the real tiles use.
 */
export function KPISkeletonRow({
  count = 6,
  className,
}: {
  count?: number;
  className?: string;
}) {
  return (
    <div className={cn("grid grid-cols-2 md:grid-cols-3 2xl:grid-cols-6 gap-6", className)}>
      {Array.from({ length: count }).map((_, i) => (
        <KPISkeleton key={i} />
      ))}
    </div>
  );
}

// ─── BLOCK SKELETON ───

/**
 * A plain rectangular shimmer for a whole zone/card region (charts, aging bar,
 * pipeline) while its data loads — same shimmer language, arbitrary height via
 * className. Prevents an empty-state ("No revenue yet") flashing mid-fetch.
 */
export function BlockSkeleton({ className }: { className?: string }) {
  return (
    <div
      role="status"
      aria-label="Loading"
      className={cn("animate-pulse rounded-xl border bg-muted/60", className)}
    />
  );
}

/** Loading copy stays opaque: fading a text-bearing skeleton loses contrast. */
export function ChartLoadingState({ label }: { label: string }) {
  return (
    <div
      role="status"
      aria-label={label}
      className="h-[280px] w-full rounded-lg bg-muted flex items-center justify-center"
    >
      <span className="text-xs font-medium text-muted-foreground">{label}</span>
    </div>
  );
}

// ─── QUERY ERROR ───

/**
 * Data-region error card — deliberately NOT page chrome. Renders in place of
 * the table/list body only, so nav/filters/tabs around it stay usable and the
 * user can still navigate away or adjust filters while retrying. No stack
 * traces — `message` should already be the user-safe string (e.g. from the
 * requestJson thrown Error in use-loads.ts), never a raw exception dump.
 */
export function QueryError({
  message,
  onRetry,
}: {
  message?: string;
  onRetry: () => void;
}) {
  return (
    <Card className="py-16 text-center border-dashed border-2 bg-muted/20">
      <Warning className="w-8 h-8 text-destructive/60 mx-auto mb-4" weight="light" />
      <h3 className="text-sm font-semibold text-foreground">Couldn&apos;t load data</h3>
      <p className="text-xs text-muted-foreground mt-2 max-w-sm mx-auto">
        {message || "Something went wrong. Check your connection and try again."}
      </p>
      <Button variant="outline" size="sm" onClick={onRetry} className="mt-5">
        Retry
      </Button>
    </Card>
  );
}
