"use client";

import { Badge } from "@/components/kit/badge";
import { Button } from "@/components/kit/button";
import { Card } from "@/components/kit/card";
import { BlockSkeleton, QueryError } from "@/components/kit/query-state";
import { MapPin, WarningCircle } from "@/components/kit/icons";
import { formatUSD } from "@/lib/money";
import type { UnplannedFreightItem } from "@/lib/trips/types";
import { formatTripDay } from "./trip-date-labels";

function FreightCard({ item }: { item: UnplannedFreightItem }) {
  return (
    <li>
      {/* Full-bleed rows own their px-4 inset; opt out of the Card default. */}
      <Card className="gap-0 px-0 py-0 shadow-none">
        <div className="flex items-start justify-between gap-3 border-b px-4 py-3">
          <div className="min-w-0">
            <p className="truncate font-mono text-sm font-bold text-foreground">
              {item.loadNumber ?? "Unnumbered load"}
            </p>
            <p className="mt-0.5 truncate text-xs text-muted-foreground">{item.customerName}</p>
          </div>
          <span className="shrink-0 font-mono text-sm font-bold tabular-nums text-foreground">
            {item.grossCents == null ? "—" : formatUSD(item.grossCents)}
          </span>
        </div>
        <div className="space-y-3 px-4 py-3">
          <div className="flex gap-2 text-xs text-foreground">
            <MapPin className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
            <p className="min-w-0">
              <span className="block truncate font-medium">{item.origin}</span>
              <span className="block truncate text-muted-foreground">to {item.destination}</span>
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant="outline">
              {item.pickupDate ? formatTripDay(item.pickupDate) : "Pickup not scheduled"}
            </Badge>
            {item.vehicleCount > 1 && (
              <Badge variant="info">{item.vehicleCount} vehicles</Badge>
            )}
          </div>
          <Button size="sm" variant="outline" href={item.billingHref} className="min-h-11 w-full">
            Open load
          </Button>
        </div>
      </Card>
    </li>
  );
}

function ExcludedFreight({ items }: { items: UnplannedFreightItem[] }) {
  if (items.length === 0) return null;
  return (
    <details className="mt-3 overflow-hidden rounded-lg border border-border bg-card">
      <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-3 px-4 py-2 text-sm font-semibold text-foreground marker:hidden">
        <span className="flex items-center gap-2">
          <WarningCircle className="size-4 text-warning" />
          {items.length} excluded from planning
        </span>
        <span className="text-xs font-medium text-muted-foreground">Review</span>
      </summary>
      <ul className="divide-y divide-border border-t border-border">
        {items.map((item) => (
          <li key={item.id} className="flex items-center justify-between gap-3 px-4 py-3">
            <div className="min-w-0">
              <p className="truncate font-mono text-sm font-semibold text-foreground">
                {item.loadNumber ?? "Unnumbered load"}
              </p>
              <p className="mt-1 text-xs leading-5 text-muted-foreground">
                {item.eligibility.message}
              </p>
            </div>
            <Button href={item.billingHref} variant="ghost" className="min-h-11 shrink-0">
              Open
            </Button>
          </li>
        ))}
      </ul>
    </details>
  );
}

export function UnplannedFreightRail({
  headingId = "unplanned-freight-heading",
  items,
  eligibleCount,
  isLoading,
  error,
  onRetry,
}: {
  headingId?: string;
  items: UnplannedFreightItem[];
  eligibleCount: number;
  isLoading: boolean;
  error: Error | null;
  onRetry: () => void;
}) {
  const eligibleItems = items.filter((item) => item.eligibility.eligible);
  const excludedItems = items.filter((item) => !item.eligibility.eligible);
  return (
    <aside aria-labelledby={headingId} className="min-w-0">
      <div className="mb-3 flex items-end justify-between gap-3">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.12em] text-primary">
            Ready to plan
          </p>
          <h2 id={headingId} className="mt-1 text-base font-bold text-foreground">
            Unplanned freight
          </h2>
        </div>
        <Badge variant="info">{eligibleCount} ready</Badge>
      </div>
      {isLoading ? (
        <div className="space-y-3">
          <BlockSkeleton className="h-44" />
          <BlockSkeleton className="h-44" />
        </div>
      ) : error ? (
        <QueryError message={error.message} onRetry={onRetry} />
      ) : eligibleItems.length === 0 ? (
        <Card className="gap-2 border-dashed px-5 py-10 text-center shadow-none">
          <p className="text-sm font-semibold text-foreground">No freight ready to plan</p>
          <p className="text-sm leading-6 text-muted-foreground">
            New unassigned loads will appear here when they are ready for a Trip.
          </p>
        </Card>
      ) : (
        <ul className="space-y-3">
          {eligibleItems.map((item) => <FreightCard key={item.id} item={item} />)}
        </ul>
      )}
      {!isLoading && !error && <ExcludedFreight items={excludedItems} />}
    </aside>
  );
}
