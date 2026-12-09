"use client";

import * as React from "react";
import { useQuery } from "@tanstack/react-query";
import { Card } from "@/components/kit/card";
import { EmptyState } from "@/components/empty-state";
import { CheckCircle, Timer, WarningCircle } from "@/components/kit/icons";
import { paymentTimingDisplay } from "@/lib/pay-velocity";

/**
 * Payment timing by broker (P-DASH.3, Zone 6). `avgDaysToPay` is retained as
 * API vocabulary, but its actual formula is paidDate - dueDate: positive means
 * late and negative means early. The UI must not subtract terms a second time.
 *
 * Source is /api/customers?ar=1 (customerARRollup) — the SAME rollup the call list
 * + Customers page read, already carrying avgDaysToPay, onTimePct, and paymentTerms
 * per broker. No new endpoint, no loads-payload bloat.
 */

interface ARRow {
  id: string;
  name: string;
  paymentTerms: string | null;
  avgDaysToPay: number | null; // mean (paidDate − dueDate); null if none paid
  onTimePct: number | null;
}

export function PayVelocity() {
  const { data, isLoading, isError } = useQuery<ARRow[]>({
    queryKey: ["customers", "ar"], // shared cache key with the call list
    queryFn: async () => {
      const res = await fetch("/api/customers?ar=1");
      if (!res.ok) throw new Error("Failed to load AR");
      return res.json();
    },
  });

  // Only brokers we've actually been paid by (avgDaysToPay non-null) have a
  // velocity; rank slowest-first (the ones to chase / factor).
  const rows = React.useMemo(
    () =>
      (data ?? [])
        .filter((c) => c.avgDaysToPay != null)
        .sort((a, b) => (b.avgDaysToPay ?? 0) - (a.avgDaysToPay ?? 0)),
    [data]
  );

  return (
    <Card className="gap-0 p-6">
      <div className="mb-4">
        <h3 className="flex items-center gap-3 [font-family:var(--font-haulspan-display)] text-base font-extrabold text-primary">
          <Timer className="text-primary" weight="bold" /> Payment Timing
        </h3>
        <p className="mt-1.5 text-sm leading-5 text-muted-foreground">
          Average days early or late versus invoice due dates · slowest first
        </p>
      </div>

      {isLoading ? (
        <div className="space-y-2.5" aria-hidden>
          {[0, 1, 2].map((i) => <div key={i} className="h-9 rounded-md bg-muted/50 animate-pulse" />)}
        </div>
      ) : isError ? (
        <EmptyState icon={Timer} title="Couldn't load pay history" description="Refresh to retry." />
      ) : rows.length === 0 ? (
        <EmptyState icon={Timer} title="No payment history yet" description="Once invoices are paid, pay speed by broker shows here." />
      ) : (
        <ul className="space-y-3">
          {rows.map((c) => {
            const timing = paymentTimingDisplay(
              c.avgDaysToPay ?? 0,
              c.paymentTerms
            );
            const late = timing.tone === "late";
            return (
              <li
                key={c.id}
                className="grid min-h-16 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-5 rounded-lg border border-border bg-card px-4 py-3"
              >
                <span className="min-w-0">
                  <span className="block truncate text-base font-semibold leading-6 text-foreground">
                    {c.name}
                  </span>
                  <span className="mt-1 block truncate text-xs leading-5 text-muted-foreground">
                    {timing.termsLabel}
                  </span>
                </span>
                <span
                  className={`inline-flex shrink-0 items-center justify-end gap-2 text-right text-sm font-semibold tabular-nums ${late ? "text-danger" : "text-success"}`}
                >
                  {late ? (
                    <WarningCircle weight="bold" aria-hidden="true" />
                  ) : (
                    <CheckCircle weight="bold" aria-hidden="true" />
                  )}
                  {timing.label}
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}
