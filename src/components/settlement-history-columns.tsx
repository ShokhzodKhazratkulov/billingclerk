"use client";

/**
 * Statement-history column defs — extracted from settlements-section.tsx
 * (P-BILLING.filters split, keeps that file under the ~600 LOC soft ceiling as
 * the history search + Status facet grew it past that line). Byte-identical
 * column behavior to the pre-split inline `columns` useMemo — a pure
 * lift-and-shift, not a rewrite. It also computes same-driver earlier-Draft
 * blockers so users can resolve chronological settlement order from the table.
 */
import { useMemo } from "react";
import { Check } from "@/components/kit/icons";
import { StatusDot } from "@/components/kit/status-dot";
import { Button } from "@/components/kit/button";
import { DriverDot } from "@/components/driver-dot";
import type { ColumnDef } from "@/components/kit/data-table";
import { formatUSD, toCSVDecimal } from "@/lib/money";
import { settlementStatusVariant } from "@/lib/status-colors";
import type { Statement } from "@/components/settlement-preview";
import { useMe } from "@/lib/hooks/use-me";

export interface UseSettlementHistoryColumnsArgs {
  statements: Statement[];
  transitioningId: string | null;
  onFinalize: (s: Statement) => void;
  onReviewProposals: (s: Statement) => void;
  onMarkPaid: (id: string) => void;
  onVoidRequest: (s: Statement) => void;
}

export function settlementPeriodLabel(s: Pick<Statement, "periodStart" | "periodEnd">): string {
  return `${s.periodStart.slice(0, 10)}–${s.periodEnd.slice(0, 10)}`;
}

export function canVoidSettlementStatus(status: string | null | undefined): boolean {
  return status === "Draft" || status === "Finalized" || status === "Paid";
}

export function canRequestSettlementVoid(
  settlement: Pick<Statement, "status" | "payableCents">
): boolean {
  return canVoidSettlementStatus(settlement.status) &&
    !(settlement.status === "Paid" && settlement.payableCents > 0);
}

export function canUseSettlementLifecycle(role: string | null | undefined): boolean {
  return role === "owner" || role === "admin" || role === "accountant";
}

export function earlierDraftBlockers(statements: readonly Statement[]): Map<string, Statement> {
  const draftBlockers = new Map<string, Statement>();
  const drafts = statements.filter(
    (s) => s.status === "Draft" && s.id && s.driverId && s.periodEnd
  );
  for (const statement of drafts) {
    const periodStart = Date.parse(statement.periodStart);
    const blocker = drafts
      .filter((candidate) =>
        candidate.id !== statement.id &&
        candidate.driverId === statement.driverId &&
        Date.parse(candidate.periodEnd) < periodStart
      )
      .sort((a, b) =>
        Date.parse(b.periodEnd) - Date.parse(a.periodEnd) ||
        Date.parse(b.periodStart) - Date.parse(a.periodStart) ||
        b.id!.localeCompare(a.id!)
      )[0];
    if (blocker && statement.id) draftBlockers.set(statement.id, blocker);
  }
  return draftBlockers;
}

export function useSettlementHistoryColumns({
  statements,
  transitioningId,
  onFinalize,
  onReviewProposals,
  onMarkPaid,
  onVoidRequest,
}: UseSettlementHistoryColumnsArgs): ColumnDef<Statement, unknown>[] {
  const { data: me } = useMe();
  const canUseLifecycle = canUseSettlementLifecycle(me?.role);

  return useMemo<ColumnDef<Statement, unknown>[]>(() => {
    const draftBlockers = earlierDraftBlockers(statements);

    return [
    {
      id: "driver",
      accessorFn: (s) => s.driver?.name ?? "",
      header: "Driver",
      meta: { mobilePriority: 1 },
      cell: ({ row }) => (
        <span className="flex items-center gap-1.5 text-sm font-medium text-foreground">
          {row.original.driverId && <DriverDot driverId={row.original.driverId} />}
          {row.original.driver?.name ?? "—"}
        </span>
      ),
    },
    {
      id: "period",
      accessorFn: (s) => (s.periodStart ? Date.parse(s.periodStart) : 0),
      header: "Period",
      sortDescFirst: true,
      cell: ({ row }) => {
        const s = row.original;
        return (
          <span className="text-xs text-muted-foreground tabular-nums">
            {s.periodStart.slice(0, 10)} → {s.periodEnd.slice(0, 10)}
          </span>
        );
      },
    },
    {
      id: "lines",
      accessorFn: (s) => s.lines.length,
      header: "Lines",
      sortDescFirst: true,
      meta: { className: "text-right", cellClassName: "text-right tabular-nums" },
      cell: ({ row }) => row.original.lines.length,
    },
    {
      id: "payable",
      accessorFn: (s) => s.payableCents, // raw cents
      header: "Payable",
      sortDescFirst: true,
      // export: dollars as plain decimal — payableCents is integer cents (AGENTS.md).
      meta: { className: "text-right", cellClassName: "text-right tabular-nums", export: (s: Statement) => toCSVDecimal(s.payableCents), mobilePriority: 2 },
      cell: ({ row }) => <span className="font-semibold">{formatUSD(row.original.payableCents)}</span>,
    },
    {
      id: "status",
      accessorFn: (s) => s.status ?? "",
      header: "Status",
      meta: { mobilePriority: 3 },
      cell: ({ row }) => {
        const st = row.original.status ?? "Draft";
        return (
          <StatusDot variant={settlementStatusVariant(st)}>
            {st}
          </StatusDot>
        );
      },
    },
    {
      id: "actions",
      header: "Actions",
      enableSorting: false,
      enableHiding: false, // carries row actions — never hideable
      // Finalized rows can carry Statement + Mark paid + Void together. The
      // fixed Ant colgroup must reserve their real width so actions scroll into
      // view instead of painting over Status and becoming unclickable.
      meta: { width: 360, className: "text-right", cellClassName: "text-right" },
      cell: ({ row }) => {
        const s = row.original;
        const draftBlocker = s.id ? draftBlockers.get(s.id) : undefined;
        return (
          <div className="flex items-center justify-end gap-2">
            {/* Statement document — only Finalized/Paid statements have a
                statementNumber (assigned at finalize); Drafts get no link. */}
            {(s.status === "Finalized" || s.status === "Paid") && s.id && (
              <Button href={`/settlements/${s.id}/statement`} variant="ghost" size="sm">Statement</Button>
            )}
            {s.status === "Draft" && s.id && (
              <Button variant="ghost" size="sm" onClick={() => onReviewProposals(s)}>
                Review lines
              </Button>
            )}
            {draftBlocker && (
              <Button variant="ghost" size="sm" onClick={() => onReviewProposals(draftBlocker)}>
                Open {settlementPeriodLabel(draftBlocker)}
              </Button>
            )}
            {canUseLifecycle && s.status === "Draft" && s.id && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => onFinalize(s)}
                disabled={transitioningId === s.id || draftBlocker != null}
                title={draftBlocker ? `Finalize or void ${settlementPeriodLabel(draftBlocker)} first.` : undefined}
              >
                <Check weight="bold" className="w-3 h-3" /> Finalize
              </Button>
            )}
            {canUseLifecycle && s.status === "Finalized" && s.id && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => onMarkPaid(s.id!)}
                disabled={transitioningId === s.id}
              >
                <Check weight="bold" className="w-3 h-3" /> Mark paid
              </Button>
            )}
            {canUseLifecycle && s.status === "Paid" && s.payableCents > 0 && (
              <span
                className="text-xs text-muted-foreground"
                title="A paid cash payout needs a formal payment reversal before this statement can be voided."
              >
                Payment reversal required
              </span>
            )}
            {canUseLifecycle && canRequestSettlementVoid(s) && s.id && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => onVoidRequest(s)}
                disabled={transitioningId === s.id}
                className="border-danger/40 text-danger hover:bg-danger-bg"
              >
                Void
              </Button>
            )}
          </div>
        );
      },
    },
    ];
  }, [canUseLifecycle, statements, transitioningId, onFinalize, onReviewProposals, onMarkPaid, onVoidRequest]);
}
