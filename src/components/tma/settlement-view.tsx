"use client";

/**
 * Driver TMA (S3) — Settlement screen: read-only mobile-list render of the
 * driver's latest Finalized statement (GET /api/tma/settlement). NOT the
 * print document (statement-document.tsx) — a simplified list view sized for
 * a phone screen. ZERO SERVER IMPORTS (C-8): `type StatementVM` is imported
 * with `import type` so it's erased at compile time (statement.ts itself only
 * pulls money.ts/settlement.ts/date-utils.ts, all pure, but the type-only
 * import keeps this file safe even if that changed). formatUSD comes from
 * money.ts, which has ZERO imports of its own — safe for a client bundle.
 */
import * as React from "react";
import { useQuery } from "@tanstack/react-query";
import { Wallet } from "@phosphor-icons/react";
import { formatUSD } from "@/lib/money";
import type { StatementVM } from "@/lib/statement";
import { tmaJson } from "@/lib/tma/request";
import { StatementSkeleton } from "./load-card-skeleton";
import { TmaVisualKit } from "./visual-kits";
import { tmaVisualKitCatalog } from "./visual-kit-registry";

interface SettlementResponse {
  statement: StatementVM | null;
  /** Present only when the caller has no driver identity (owner self-test). */
  reason?: "no_driver_profile";
}

function SummaryRow({ label, cents, strong = false }: { label: string; cents: number; strong?: boolean }) {
  return (
    <div className="flex items-center justify-between py-1.5">
      <span
        className={
          strong
            ? "text-sm font-semibold text-[var(--tma-text,#0a0a0a)]"
            : "text-sm text-[var(--tma-hint,#707579)]"
        }
      >
        {label}
      </span>
      <span
        className={
          strong
            ? "tma-money text-base font-bold text-[var(--tma-text,#0a0a0a)]"
            : "tma-money text-sm font-medium text-[var(--tma-text,#0a0a0a)]"
        }
      >
        {formatUSD(cents)}
      </span>
    </div>
  );
}

export function SettlementView() {
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ["tma", "settlement"],
    queryFn: () => tmaJson<SettlementResponse>("/api/tma/settlement"),
  });

  if (isLoading) return <StatementSkeleton />;
  if (isError) {
    return (
      <div className="p-4">
        <TmaVisualKit
          {...tmaVisualKitCatalog.queryError}
          title="Couldn't load your statement"
          action={{
            label: "Retry",
            onClick: () => void refetch(),
          }}
          compact
          className="tma-animate-in"
        />
      </div>
    );
  }

  const vm = data?.statement ?? null;
  if (!vm) {
    // Owner self-test has no driver identity → the route returns reason
    // "no_driver_profile". Show owner-specific copy so the empty state doesn't read
    // as "this driver has no settlements" (there IS no driver here).
    const isOwnerPreview = data?.reason === "no_driver_profile";
    const kit = isOwnerPreview
      ? tmaVisualKitCatalog.ownerSettlementPreview
      : tmaVisualKitCatalog.noSettlements;

    return (
      <div className="p-4">
        <TmaVisualKit
          {...kit}
          compact
        />
      </div>
    );
  }

  return (
    <div className="space-y-5 p-4 pb-8">
      <header className="space-y-2">
        <div className="tma-hero p-4">
          <div className="relative z-10 flex items-center justify-between gap-3">
            <div className="min-w-0">
              <p className="tma-compact-label">Settlement</p>
              <h1 className="tma-type-title mt-1 text-[var(--tma-text,#0a0a0a)]">Statement</h1>
              <p className="mt-1 text-sm text-[var(--tma-hint,#707579)]">{vm.meta.workPeriodLabel}</p>
              {vm.meta.statementNumber != null && (
                <p className="tma-tabular mt-0.5 text-xs text-[var(--tma-hint,#707579)]">
                  No. {vm.meta.statementNumber}
                </p>
              )}
            </div>
            <Wallet className="size-6 shrink-0 text-[var(--tma-hint,#707579)]" weight="duotone" />
          </div>
        </div>
        <div className="tma-kpi">
          <span className="tma-kpi-label">Trips and direct loads</span>
          <span className="tma-kpi-value tma-tabular">
            {vm.meta.totalTrips} trip{vm.meta.totalTrips === 1 ? "" : "s"} · {vm.trips.length} direct load{vm.trips.length === 1 ? "" : "s"}
          </span>
          <span className="text-xs text-[var(--tma-hint,#707579)]">{vm.meta.milesCoverageLabel}</span>
        </div>
      </header>

      <section className="space-y-0.5 tma-panel tma-surface">
        <SummaryRow label="Total gross" cents={vm.moneySummary.loadGrossCents} />
        <SummaryRow label="Earnings" cents={vm.moneySummary.earningCents} />
        {vm.moneySummary.codCollectedCents !== 0 && (
          <SummaryRow label="COD collected" cents={-Math.abs(vm.moneySummary.codCollectedCents)} />
        )}
        {vm.moneySummary.recurringCents !== 0 && (
          // Recurring is a positive-magnitude withholding (statement.ts sums it
          // into the deduction side) — render negated like COD/Deductions so it
          // reads as the subtraction it is.
          <SummaryRow label="Recurring" cents={-Math.abs(vm.moneySummary.recurringCents)} />
        )}
        {vm.moneySummary.deductionsCents !== 0 && (
          <SummaryRow label="Deductions" cents={-Math.abs(vm.moneySummary.deductionsCents)} />
        )}
        <SummaryRow label="Net pay" cents={vm.moneySummary.netPayCents} />
        <SummaryRow label="Previous balance" cents={vm.moneySummary.previousBalanceCents} />
        <div className="tma-divider my-1.5" />
        <SummaryRow label="Net payout" cents={vm.moneySummary.payoutCents} strong />
        <SummaryRow label="Closing balance" cents={vm.moneySummary.closingBalanceCents} />
      </section>

      <section className="space-y-2">
        {vm.tripRows.length > 0 && (
          <details className="tma-panel tma-surface" open>
            <summary className="flex min-h-[var(--tma-touch-target-min)] cursor-pointer items-center text-sm font-medium text-[var(--tma-text,#0a0a0a)]">
              Trips · frozen pay records
            </summary>
            <div className="mt-3 space-y-4">
              {vm.tripRows.map((trip) => (
                <div key={trip.tripId} className="border-l-2 border-[var(--tma-line,#e5e7eb)] pl-3 text-sm">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="font-semibold text-[var(--tma-text,#0a0a0a)]">Trip {trip.tripNumber}</p>
                      <p className="text-xs text-[var(--tma-hint,#707579)]">
                        {trip.loads.length} load{trip.loads.length === 1 ? "" : "s"} · {trip.brokerCount} broker{trip.brokerCount === 1 ? "" : "s"} · {trip.pickupCount} pickups · {trip.deliveryCount} deliveries
                      </p>
                      <p className="mt-1 text-xs text-[var(--tma-hint,#707579)]">{trip.payBasisLabel}</p>
                    </div>
                    <span className="tma-money shrink-0 font-semibold text-[var(--tma-text,#0a0a0a)]">{formatUSD(trip.driverEarningCents)}</span>
                  </div>
                  <div className="mt-2 space-y-1">
                    {trip.loads.map((load) => (
                      <p key={load.loadId} className="text-xs text-[var(--tma-hint,#707579)]">
                        {load.loadNumber ?? load.loadId} · {load.customerName}
                      </p>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </details>
        )}

        {vm.trips.length > 0 && <details className="tma-panel tma-surface">
          <summary className="flex min-h-[var(--tma-touch-target-min)] cursor-pointer items-center text-sm font-medium text-[var(--tma-text,#0a0a0a)]">
            Direct loads · {vm.meta.milesCoverageLabel}
          </summary>
          <div className="mt-3 space-y-3">
            {vm.trips.map((t) => (
              <div key={t.loadId} className="flex items-start justify-between gap-2 text-sm">
                <div className="min-w-0">
                  <p className="truncate font-medium text-[var(--tma-text,#0a0a0a)]">
                    {t.loadNumber ?? "Load"}
                  </p>
                  <p className="text-xs text-[var(--tma-hint,#707579)]">
                    {t.origin} → {t.destination}
                  </p>
                </div>
                <span className="tma-money shrink-0 font-medium text-[var(--tma-text,#0a0a0a)]">
                  {formatUSD(t.netCents)}
                </span>
              </div>
            ))}
          </div>
        </details>}

        {vm.deductions.length > 0 && (
          <details className="tma-panel tma-surface">
            <summary className="flex min-h-[var(--tma-touch-target-min)] cursor-pointer items-center text-sm font-medium text-[var(--tma-text,#0a0a0a)]">
              Deductions
            </summary>
            <div className="mt-3 space-y-2">
              {vm.deductions.map((d, i) => (
                <div key={i} className="flex items-center justify-between gap-2 text-sm">
                  <span className="text-[var(--tma-hint,#707579)]">{d.label}</span>
                  <span className="tma-money font-medium text-[var(--tma-text,#0a0a0a)]">
                    {formatUSD(d.thisStatementCents)}
                  </span>
                </div>
              ))}
            </div>
          </details>
        )}

        {vm.codCollected.length > 0 && (
          <details className="tma-panel tma-surface">
            <summary className="flex min-h-[var(--tma-touch-target-min)] cursor-pointer items-center text-sm font-medium text-[var(--tma-text,#0a0a0a)]">
              COD Collected by Driver
            </summary>
            <p className="mt-1 text-xs text-[var(--tma-hint,#707579)]">Policy: {vm.codPolicyLabel}</p>
            <div className="mt-3 space-y-2">
              {vm.codCollected.map((line) => (
                <div key={line.loadId} className="flex items-start justify-between gap-2 text-sm">
                  <div className="min-w-0">
                    <p className="font-medium text-[var(--tma-text,#0a0a0a)]">
                      {line.loadNumber ?? "Load"}
                    </p>
                    <p className="text-xs text-[var(--tma-hint,#707579)]">{line.policyLabel}</p>
                  </div>
                  <span className="tma-money shrink-0 font-medium text-[var(--tma-text,#0a0a0a)]">
                    −{formatUSD(line.amountCents)}
                  </span>
                </div>
              ))}
            </div>
          </details>
        )}

        {vm.recurring.length > 0 && (
          <details className="tma-panel tma-surface">
            <summary className="flex min-h-[var(--tma-touch-target-min)] cursor-pointer items-center text-sm font-medium text-[var(--tma-text,#0a0a0a)]">
              Recurring charges
            </summary>
            <div className="mt-3 space-y-2">
              {vm.recurring.map((line) => (
                <div key={line.label} className="flex items-start justify-between gap-2 text-sm">
                  <div>
                    <p className={line.waived ? "line-through text-[var(--tma-hint,#707579)]" : "text-[var(--tma-text,#0a0a0a)]"}>{line.label}</p>
                    {line.waived && <p className="text-xs text-[var(--tma-hint,#707579)]">Waived · {line.waivedReason}</p>}
                  </div>
                  <span
                    className={`tma-money ${
                      line.waived
                        ? "line-through text-[var(--tma-hint,#707579)]"
                        : "font-medium"
                    }`}
                  >
                    {formatUSD(line.appliedAmountCents)}
                  </span>
                </div>
              ))}
            </div>
          </details>
        )}
      </section>
    </div>
  );
}
