"use client";

import * as React from "react";
import { Badge } from "@/components/kit/badge";
import { Button } from "@/components/kit/button";
import { Input } from "@/components/kit/input";
import { QueryError } from "@/components/kit/query-state";
import { formatDateUTC } from "@/lib/date-utils";
import {
  useInvoicePayments,
  useReversePayment,
  type InvoicePaymentRow,
} from "@/lib/hooks/use-payments";
import { formatUSD } from "@/lib/money";
import {
  directionLabel,
  invoiceArBalanceCents,
  shortPayReasonLabel,
} from "@/lib/payments/payment-view";

export interface PaymentHistoryPanelProps {
  financialsId: string;
  canReverse?: boolean;
}

function postingDetail(row: InvoicePaymentRow): string {
  const details = [row.method, row.referenceNumber, row.postedByEmail ?? row.actorKind]
    .filter((value): value is string => Boolean(value));
  return details.join(" · ");
}

export function PaymentHistoryPanel({
  financialsId,
  canReverse = true,
}: PaymentHistoryPanelProps) {
  const history = useInvoicePayments(financialsId);
  const reverse = useReversePayment();
  const [reversingId, setReversingId] = React.useState<string | null>(null);
  const [reason, setReason] = React.useState("");

  React.useEffect(() => {
    setReversingId(null);
    setReason("");
    reverse.reset();
    // A newly selected invoice starts a fresh reversal intent.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [financialsId]);

  if (history.isLoading) {
    return <p className="col-span-2 text-xs text-muted-foreground">Loading payment history…</p>;
  }
  if (history.error) {
    return (
      <div className="col-span-2">
        <QueryError message={history.error.message} onRetry={() => void history.refetch()} />
      </div>
    );
  }
  if (!history.data) return null;

  const { financials, payments } = history.data;
  const openCents = financials.invoiceVoidedAt ? 0 : invoiceArBalanceCents(
    financials.grossRate,
    financials.paidAmountCents,
    financials.writeOffCents,
    financials.invoiceAccessorialCents,
  );

  async function submitReversal(paymentId: string) {
    const clean = reason.trim();
    if (!clean || reverse.isPending) return;
    try {
      await reverse.mutateAsync({ financialsId, paymentId, reason: clean });
      setReversingId(null);
      setReason("");
    } catch {
      // Keep the form and inline refusal in place.
    }
  }

  return (
    <div className="col-span-2 space-y-3 rounded-md border bg-muted/20 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="text-xs font-semibold text-foreground">Payment history</p>
          <p className="text-2xs text-muted-foreground">
            Cash {formatUSD(financials.paidAmountCents ?? 0)} · credits / write-offs {formatUSD(financials.writeOffCents ?? 0)}
          </p>
        </div>
        <div className="text-right">
          <p className="text-2xs uppercase tracking-wide text-muted-foreground">Open balance</p>
          <p className="text-sm font-semibold tabular-nums">{formatUSD(openCents)}</p>
        </div>
      </div>

      {payments.length === 0 ? (
        <p className="text-xs text-muted-foreground">No ledger activity yet.</p>
      ) : (
        <ol className="space-y-2">
          {payments.map((row) => {
            const reversal = row.direction === "reversal";
            const voided = row.voidedAt !== null;
            const reversible = canReverse && !reversal && !voided;
            return (
              <li key={row.id} className="rounded-md border bg-card p-2.5">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-xs font-medium">{row.direction === "adjustment" && row.shortPayNotes?.startsWith("Invoice credit: ") ? "Invoice credit" : directionLabel(row.direction)}</span>
                      {voided ? <Badge variant="neutral">Reversed</Badge> : null}
                      {row.shortPayReasonCode ? (
                        <Badge variant="warning">{shortPayReasonLabel(row.shortPayReasonCode)}</Badge>
                      ) : null}
                    </div>
                    <p className="mt-0.5 truncate text-2xs text-muted-foreground">
                      {formatDateUTC(row.receivedDate)}{postingDetail(row) ? ` · ${postingDetail(row)}` : ""}
                    </p>
                    {row.shortPayNotes ? <p className="mt-1 text-xs text-muted-foreground">{row.shortPayNotes}</p> : null}
                    {row.voidReason ? <p className="mt-1 text-xs text-danger">Reason: {row.voidReason}</p> : null}
                  </div>
                  <div className="shrink-0 text-right">
                    <p className="text-sm font-semibold tabular-nums">{formatUSD(row.amountCents)}</p>
                    {row.feeCents != null ? <p className="text-2xs text-muted-foreground">Fee {formatUSD(row.feeCents)}</p> : null}
                    {reversible ? (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="mt-1 h-7 px-2 text-xs text-danger"
                        onClick={() => {
                          setReversingId(row.id);
                          setReason("");
                          reverse.reset();
                        }}
                      >
                        Reverse
                      </Button>
                    ) : null}
                  </div>
                </div>

                {reversingId === row.id ? (
                  <div className="mt-2 grid gap-2 border-t pt-2">
                    <Input
                      aria-label="Reason for reversing payment"
                      value={reason}
                      maxLength={1000}
                      onChange={(event) => setReason(event.target.value)}
                      placeholder="Required reversal reason"
                    />
                    {reverse.error ? <p role="alert" className="text-xs text-danger">{reverse.error.message}</p> : null}
                    <div className="flex justify-end gap-2">
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => { setReversingId(null); setReason(""); }}
                        disabled={reverse.isPending}
                      >
                        Cancel
                      </Button>
                      <Button
                        type="button"
                        variant="destructive"
                        size="sm"
                        disabled={reason.trim().length === 0 || reverse.isPending}
                        onClick={() => void submitReversal(row.id)}
                      >
                        {reverse.isPending ? "Reversing…" : "Confirm reversal"}
                      </Button>
                    </div>
                  </div>
                ) : null}
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}
