import * as React from "react";

import { formatDateUTC } from "@/lib/date-utils";
import { formatUSD } from "@/lib/money";
import type { StatementTripRow } from "@/lib/statement";

function countLabel(count: number, singular: string): string {
  return `${count.toLocaleString("en-US")} ${singular}${count === 1 ? "" : "s"}`;
}

function MoneyFact({ label, cents }: { label: string; cents: number }) {
  return (
    <div className="flex items-baseline justify-between gap-4 py-1">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="tabular-nums text-[13px] font-semibold text-foreground">
        {formatUSD(cents)}
      </dd>
    </div>
  );
}

export function StatementTripSection({ rows }: { rows: StatementTripRow[] }) {
  if (rows.length === 0) return null;
  return (
    <section className="space-y-3 py-5">
      <h2 className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
        Trips
      </h2>
      {rows.map((trip) => (
        <article
          key={trip.tripId}
          className="break-inside-avoid rounded-lg border border-border bg-muted/15 p-4"
        >
          <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border pb-3">
            <div>
              <h3 className="text-sm font-semibold text-foreground">
                Trip {trip.tripNumber}
                <span className="font-normal text-muted-foreground">
                  {" · "}{formatDateUTC(trip.completedAt)}
                </span>
              </h3>
              <p className="mt-1 text-xs text-muted-foreground">
                {[
                  countLabel(trip.loads.length, "load"),
                  countLabel(trip.brokerCount, "broker"),
                  countLabel(trip.pickupCount, "pickup"),
                  countLabel(trip.deliveryCount, "delivery"),
                ].join(" · ")}
              </p>
            </div>
            <span className="rounded-full border border-border bg-background px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
              Frozen pay record
            </span>
          </div>

          <div className="grid gap-4 py-3 sm:grid-cols-2">
            <dl>
              <MoneyFact label="Trip gross" cents={trip.grossCents} />
              <div className="flex items-baseline justify-between gap-4 py-1">
                <dt className="text-xs text-muted-foreground">Pay basis</dt>
                <dd className="text-right text-[13px] font-medium text-foreground">
                  {trip.payBasisLabel}
                </dd>
              </div>
              <MoneyFact label="Driver earning" cents={trip.driverEarningCents} />
            </dl>
            <div>
              <p className="mb-2 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                Loads
              </p>
              <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                {trip.loads.map((load) => (
                  <div key={load.loadId} className="text-xs text-foreground">
                    <span className="font-medium">{load.loadNumber ?? load.loadId}</span>
                    <span className="text-muted-foreground"> · {load.customerName}</span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </article>
      ))}
    </section>
  );
}
