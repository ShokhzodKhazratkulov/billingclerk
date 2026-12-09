"use client";

/**
 * Settlement preview/void presentational pieces — extracted from
 * settlements-section.tsx (P-BILLING.filters split, keeps that file under the
 * ~600 LOC soft ceiling as the history search + Status facet grew it past that
 * line). Byte-identical behavior to the pre-split inline VoidDialog /
 * StatementLines / Totals. Also owns the shared `Line`/`Statement` types both
 * files need (settlements-section.tsx re-exports them for back-compat with
 * anything importing those names from there).
 */
import React, { useState } from "react";
import { Input } from "@/components/kit/input";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/kit/alert-dialog";
import { formatDateUTC } from "@/lib/date-utils";
import { formatUSD } from "@/lib/money";
import {
  DEFAULT_SETTLEMENT_ELIGIBILITY_BASIS,
  SETTLEMENT_ELIGIBILITY_BASIS_LABELS,
  settlementBasisSourceLabel,
  type SettlementBasisSource,
  type SettlementEligibilityBasis,
} from "@/lib/settlement-eligibility-basis";
// settlement-kinds has ZERO server imports, so a client component can share the
// earning/withholding split with the server. Importing from @/lib/settlement
// here would pull in Prisma and break the build (C-8).
import { isEarningKind, type SettlementLineKind } from "@/lib/settlement-kinds";

export type Line = {
  id?: string;
  kind: SettlementLineKind;
  loadId: string | null;
  label: string;
  amountCents: number;
  proposedAmountCents?: number | null;
  sourceType?: "load-pay" | "claim" | "cod" | "plan" | "recurring" | "manual" | null;
  codPolicy?: "off" | "full" | "companyShare" | null;
  policySource?: "org" | "driver" | "line" | null;
  overrideReason?: string | null;
  waivedAt?: string | null;
  waivedReason?: string | null;
  sourceSnapshot?: {
    allocationStatus?: "confirmed" | "unavailable";
    allocatedGrossCents?: number;
    companyShareCents?: number;
    eligibilityBasis?: SettlementEligibilityBasis;
    basisDate?: string;
    basisSource?: SettlementBasisSource;
    pickupDate?: string | null;
    deliveryDate?: string | null;
    createdAt?: string;
  } | null;
};
export type Statement = {
  id?: string;
  driver?: { name: string };
  driverId?: string;
  statementNumber?: number | null;
  periodStart: string;
  periodEnd: string;
  status?: string;
  paymentMethod?: string | null;
  paidDate?: string | null;
  lines: Line[];
  grossPayCents: number;
  withheldCents: number;
  payableCents: number;
  preview?: boolean;
  version?: number;
  eligibilityBasis?: SettlementEligibilityBasis;
  loadCount?: number;
  fallbackCount?: number;
  previewDigest?: string;
  codPolicyLabel?: string;
};

/** Number of actual load-pay rows; deductions and COD/claim rows are not loads. */
export function settlementLoadCount(lines: readonly Line[]): number {
  return lines.filter(
    (line) =>
      line.kind === "load" &&
      line.loadId != null &&
      (line.sourceType == null || line.sourceType === "load-pay")
  ).length;
}

export function settlementPreviewSummary(s: Statement): string {
  const loadCount = s.loadCount ?? settlementLoadCount(s.lines);
  const basisLabel = s.eligibilityBasis
    ? SETTLEMENT_ELIGIBILITY_BASIS_LABELS[s.eligibilityBasis].toLowerCase()
    : SETTLEMENT_ELIGIBILITY_BASIS_LABELS[DEFAULT_SETTLEMENT_ELIGIBILITY_BASIS].toLowerCase();
  const fallbackCopy = s.fallbackCount
    ? ` · ${s.fallbackCount} legacy fallback${s.fallbackCount === 1 ? "" : "s"}`
    : "";
  return `${loadCount} ${loadCount === 1 ? "load" : "loads"} · oldest to newest by ${basisLabel}${fallbackCopy}`;
}

/** Dedicated Void dialog: money summary + a REQUIRED reason (kept for audit).
 *  The destructive confirm stays disabled until the reason is non-empty. */
export const VoidDialog: React.FC<{
  statement: Statement | null;
  onClose: () => void;
  onConfirm: (reason: string) => void;
}> = ({ statement, onClose, onConfirm }) => {
  const [reason, setReason] = useState("");

  const trimmed = reason.trim();
  const loadCount = statement ? settlementLoadCount(statement.lines) : 0;
  const voidCopy = statement?.status === "Draft"
    ? `Discards this Draft. Its ${loadCount} load${loadCount === 1 ? "" : "s"} remain unsettled.`
    : `Releases ${loadCount} load${loadCount === 1 ? "" : "s"} back to unsettled.`;

  return (
    <AlertDialog open={statement !== null} onOpenChange={(next) => { if (!next) onClose(); }}>
      <AlertDialogContent
        afterOpenChange={(nextOpen) => {
          if (!nextOpen) setReason("");
        }}
      >
        <AlertDialogHeader>
          <AlertDialogTitle>Void statement for {statement?.driver?.name ?? "this driver"}?</AlertDialogTitle>
          <AlertDialogDescription>
            {statement && (
              <>
                {voidCopy}{" "}
                Gross pay {formatUSD(statement.grossPayCents)}, withheld {formatUSD(statement.withheldCents)}, payable {formatUSD(statement.payableCents)}.
              </>
            )}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <label htmlFor="settlement-void-reason" className="space-y-1.5 block">
          <span className="text-xs font-medium text-muted-foreground">Void reason (required, kept for audit)</span>
          <Input
            id="settlement-void-reason"
            autoFocus
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="e.g. Entered against the wrong period"
          />
        </label>
        <AlertDialogFooter>
          <AlertDialogCancel onClick={onClose}>Cancel</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            disabled={trimmed.length === 0}
            onClick={() => onConfirm(trimmed)}
          >
            Void statement
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
};

function loadBasisDetail(line: Line): string | null {
  const snapshot = line.sourceSnapshot;
  if (!snapshot?.basisDate || !snapshot.basisSource) return null;
  const source = settlementBasisSourceLabel(snapshot.basisSource);
  const fallback = snapshot.eligibilityBasis && snapshot.basisSource !== snapshot.eligibilityBasis
    ? " fallback"
    : "";
  return `${source}${fallback}: ${formatDateUTC(snapshot.basisDate)}`;
}

export const StatementLines: React.FC<{ lines: Line[] }> = ({ lines }) => (
  <div className="divide-y border rounded-md">
    {lines.length === 0 && <div className="p-3 text-sm text-muted-foreground">No delivered loads in this period.</div>}
    {lines.map((l, i) => {
      const basisDetail = loadBasisDetail(l);
      return (
        <div key={l.id ?? i} className="flex items-center justify-between px-3 py-2 text-sm">
          <span className="min-w-0">
            <span className={l.waivedAt ? "text-muted-foreground line-through" : "text-foreground"}>
              {!isEarningKind(l.kind) && <span className="text-xs uppercase text-muted-foreground mr-2">{l.kind}</span>}
              {l.label}{l.waivedAt ? ` · Waived (${l.waivedReason ?? "this statement"})` : ""}
            </span>
            {basisDetail && <span className="block text-xs text-muted-foreground">{basisDetail}</span>}
          </span>
          {/* The rendered sign must agree with computePayable, or the driver reads
              a statement that does not reconcile to its own total. */}
          <span className={`tabular-nums ${isEarningKind(l.kind) ? "text-foreground" : "text-destructive"}`}>
            {isEarningKind(l.kind) ? "" : "−"}{formatUSD(l.waivedAt ? 0 : l.amountCents)}
          </span>
        </div>
      );
    })}
  </div>
);

export const Totals: React.FC<{ s: Statement }> = ({ s }) => (
  <div className="space-y-1 text-sm">
    <div className="flex justify-between text-muted-foreground">
      <span>Gross pay</span><span className="tabular-nums">{formatUSD(s.grossPayCents)}</span>
    </div>
    <div className="flex justify-between text-muted-foreground">
      <span>Withheld</span><span className="tabular-nums">−{formatUSD(s.withheldCents)}</span>
    </div>
    <div className="flex justify-between font-semibold border-t pt-1">
      <span>Payable</span><span className="tabular-nums">{formatUSD(s.payableCents)}</span>
    </div>
  </div>
);
