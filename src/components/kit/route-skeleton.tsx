"use client";

/**
 * antd migration plan §5 P8 — moved from src/components/ui/route-skeleton.tsx.
 * Page-shaped loading skeleton for route-level loading.tsx boundaries. Mirrors
 * the common route layout — a PageHeader-sized title/description bar over a
 * bordered table card — so the streaming state matches the shape that lands,
 * instead of the root generic spinner.
 *
 * antd `Skeleton.Input`/`Skeleton.Node` replace the house `<Skeleton>` div +
 * the query-state.tsx `TableSkeleton` shimmer this file used pre-migration —
 * query-state.tsx itself is untouched (still used directly by ~10 other
 * data-surface components outside this file's scope) so its `TableSkeleton`
 * is intentionally NOT reused here; this component now owns its own
 * antd-shimmer table shape instead.
 *
 * a11y: same contract as before — `role="status"` + `aria-label="Loading
 * data"` on the table region so screen readers announce the loading state
 * once, not once per shimmer bar.
 *
 * CLIENT BOUNDARY (C-8): imported by 6 server `loading.tsx` files. This module
 * must stay client-side because React Server Components expose `Skeleton` as a
 * client reference, not the runtime object that owns the static `.Input`
 * subcomponent. Without this directive, every `<Skeleton.Input>` is undefined
 * during a route transition and the loading boundary crashes the route.
 */
import { Skeleton } from "antd";
import { cn } from "@/lib/utils";

export function RouteSkeleton({
  rows = 8,
  cols = 6,
  className,
}: {
  rows?: number;
  cols?: number;
  className?: string;
}) {
  return (
    <div className={cn("max-w-[1200px] mx-auto px-8 py-10 space-y-6", className)}>
      {/* PageHeader-shaped bar: title line + description line. */}
      <div className="flex flex-col gap-2">
        <Skeleton.Input active size="large" style={{ width: 192, height: 28 }} />
        <Skeleton.Input active size="small" style={{ width: 320, height: 16 }} />
      </div>
      <div
        role="status"
        aria-label="Loading data"
        className="rounded-md border overflow-hidden"
      >
        {/* Header row */}
        <div className="flex items-center gap-4 border-b px-4 py-3">
          {Array.from({ length: cols }).map((_, c) => (
            <Skeleton.Input key={c} active size="small" block style={{ height: 12 }} />
          ))}
        </div>
        {/* Body rows */}
        {Array.from({ length: rows }).map((_, r) => (
          <div key={r} className="flex items-center gap-4 border-b px-4 py-3.5 last:border-0">
            {Array.from({ length: cols }).map((_, c) => (
              <Skeleton.Input key={c} active size="small" block style={{ height: 14 }} />
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}
