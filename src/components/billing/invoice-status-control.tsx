"use client";

import { KitButton } from "@/components/kit/button";
import { StatusDot } from "@/components/kit/status-dot";
import type { Load } from "@/lib/hooks/use-loads";
import { isBilled } from "@/lib/invoice-status";
import {
  canMarkPaidRole,
  markPaidIneligibleReason,
  MARK_PAID_INELIGIBLE_LABEL,
} from "@/lib/mark-paid-eligibility";
import { invoiceStatusVariant } from "@/lib/status-colors";

/** Invoice/payment status plus the governed mark-paid affordance. The server
 * independently enforces both role and eligibility; this mirrors that result
 * so the drawer explains a refusal before a request is sent. */
export function InvoiceStatusControl({
  load,
  role,
  onMarkPaidClick,
}: {
  load: Load;
  role: string | undefined;
  onMarkPaidClick: () => void;
}) {
  const fin = load.financials;
  const status = fin?.invoiceStatus ?? "Pending";
  const billed = isBilled(fin?.invoiceNumber, fin?.invoiceStatus);
  const reason = markPaidIneligibleReason({
    paymentMethod: load.paymentMethod,
    invoiceNumber: fin?.invoiceNumber,
    invoiceStatus: fin?.invoiceStatus,
    billed,
  });
  const roleAllowed = canMarkPaidRole(role);

  if (!fin && load.orderId) return (
    <p className="col-span-2 text-xs text-muted-foreground">
      This split load carries an operational allocation. Open the order’s invoiced load in Billing to record payments, credits or write-offs.
    </p>
  );

  return (
    <div className="col-span-2 flex items-center justify-between gap-3 rounded-md border bg-muted/30 px-3 py-2.5">
      <div className="flex flex-col gap-1">
        <span className="text-2xs font-medium text-muted-foreground uppercase tracking-wide">Payment status</span>
        <StatusDot variant={invoiceStatusVariant(status)} className="w-fit">{status}</StatusDot>
      </div>
      {roleAllowed ? (
        reason ? (
          <span className="text-xs text-muted-foreground text-right">{MARK_PAID_INELIGIBLE_LABEL[reason]}</span>
        ) : (
          <KitButton onClick={onMarkPaidClick} variant="outline" size="sm" className="shrink-0">
            Payment / credit / write-off
          </KitButton>
        )
      ) : (
        <span className="text-xs text-muted-foreground text-right">
          {reason ? MARK_PAID_INELIGIBLE_LABEL[reason] : "Only owner/admin/accountant can mark paid"}
        </span>
      )}
    </div>
  );
}
