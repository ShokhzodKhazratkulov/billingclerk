"use client";

import * as React from "react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/kit/dialog";
import { Button } from "@/components/kit/button";
import { Input } from "@/components/kit/input";
import { Label } from "@/components/kit/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/kit/select";
import { formatUSD, toCentsStrict, toDollars } from "@/lib/money";
import { localCalendarDay } from "@/lib/date-utils";
import { usePostPayment } from "@/lib/hooks/use-payments";
import { invoiceArBalanceCents } from "@/lib/payments/payment-view";
import {
  PAYMENT_METHODS,
  SHORT_PAY_REASON_CODES,
  type PaymentDirection,
  type PaymentMethod,
  type ShortPayReasonCode,
} from "@/lib/payments/payment-vocabulary";

type EconomicDirection = Exclude<PaymentDirection, "reversal">;

export interface PaymentPostDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  financialsId: string | null | undefined;
  grossCents: number | null | undefined;
  invoiceAccessorialCents?: number | null;
  paidAmountCents?: number | null;
  writeOffCents?: number | null;
  loadLabel?: string;
  remittanceBatchId?: string | null;
  onPosted?: (result: { becamePaid: boolean; deduplicated: boolean }) => void;
}

function dollars(cents: number): string {
  return toDollars(cents).toFixed(2);
}

function positiveMoneyError(value: string): string | null {
  try {
    return toCentsStrict(value) > 0 ? null : "Enter an amount greater than zero.";
  } catch {
    return "Enter dollars and cents without commas.";
  }
}

function optionalFeeError(value: string): string | null {
  if (value.trim() === "") return null;
  try {
    return toCentsStrict(value) >= 0 ? null : "Fee cannot be negative.";
  } catch {
    return "Enter a valid fee without commas.";
  }
}

export function PaymentPostDialog({
  open,
  onOpenChange,
  financialsId,
  grossCents,
  invoiceAccessorialCents = 0,
  paidAmountCents = null,
  writeOffCents = null,
  loadLabel,
  remittanceBatchId,
  onPosted,
}: PaymentPostDialogProps) {
  const post = usePostPayment();
  const [amount, setAmount] = React.useState("");
  const [fee, setFee] = React.useState("");
  const [direction, setDirection] = React.useState<EconomicDirection>("receipt");
  const [method, setMethod] = React.useState<PaymentMethod>("ach");
  const [reference, setReference] = React.useState("");
  const [receivedDate, setReceivedDate] = React.useState("");
  const [reasonCode, setReasonCode] = React.useState<ShortPayReasonCode | null>(null);
  const [notes, setNotes] = React.useState("");
  const requestId = React.useRef<string | null>(null);
  const initialized = React.useRef(false);
  const initializedFinancialsId = React.useRef<string | null | undefined>(undefined);

  const openCents = grossCents == null
    ? null
    : invoiceArBalanceCents(
        grossCents,
        paidAmountCents,
        writeOffCents,
        invoiceAccessorialCents ?? 0,
      );

  React.useEffect(() => {
    if (!open) {
      initialized.current = false;
      initializedFinancialsId.current = undefined;
      return;
    }
    // Cache invalidation can refresh the open balance while this dialog is
    // mounted. That must never erase operator input. Initialize only for a new
    // opening or when the selected invoice itself changes.
    if (initialized.current && initializedFinancialsId.current === financialsId) return;
    initialized.current = true;
    initializedFinancialsId.current = financialsId;
    setAmount(openCents != null && openCents > 0 ? dollars(openCents) : "");
    setFee("");
    setDirection("receipt");
    setMethod("ach");
    setReference("");
    setReceivedDate(localCalendarDay());
    setReasonCode(null);
    setNotes("");
    requestId.current = crypto.randomUUID();
    post.reset();
  }, [open, financialsId, openCents, post]);

  const amountError = amount.trim() === "" ? "Amount is required." : positiveMoneyError(amount);
  const feeError = direction === "receipt" ? optionalFeeError(fee) : null;
  const reasonError = direction === "shortpay" && reasonCode === null
    ? "Choose a short-pay reason."
    : null;
  const reductionError = direction !== "receipt" && (!notes.trim()
    ? "A reason is required for a credit or write-off."
    : !amountError && openCents != null && toCentsStrict(amount) > openCents
      ? "The reduction cannot exceed the remaining invoice balance." : null);
  const valid = Boolean(financialsId) && !amountError && !feeError && !reasonError && !reductionError && receivedDate.length > 0;

  async function submit() {
    if (!valid || !financialsId || post.isPending) return;
    try {
      const result = await post.mutateAsync({
        requestId: requestId.current ?? (requestId.current = crypto.randomUUID()),
        financialsId,
        amount,
        fee: direction === "receipt" ? (fee.trim() || null) : null,
        direction,
        method: direction === "receipt" ? method : "offset",
        referenceNumber: reference.trim() || null,
        receivedDate,
        shortPayReasonCode: direction === "shortpay" ? reasonCode : null,
        shortPayNotes: direction === "adjustment" ? `Invoice credit: ${notes.trim()}` : notes.trim() || null,
        remittanceBatchId: remittanceBatchId ?? null,
      });
      onPosted?.({
        becamePaid: result.recompute.becamePaid,
        deduplicated: result.deduplicated,
      });
      onOpenChange(false);
    } catch {
      // React Query retains the typed refusal below; the dialog stays open and
      // the operator's fields survive the render.
    }
  }

  return (
    <Dialog open={open} onOpenChange={(next) => !post.isPending && onOpenChange(next)}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Record payment activity</DialogTitle>
          <DialogDescription>
            {loadLabel ? `Load ${loadLabel}. ` : ""}
            Post cash received or an explicitly approved balance reduction.
            {openCents != null ? ` Current open balance: ${formatUSD(openCents)}.` : ""}
            {" "}{direction === "receipt" ? "Excess cash remains an invoice credit in payment history."
              : "A non-cash reduction is limited to the remaining balance. It preserves receipts and issues no refund. QuickBooks and external reconciliations are not changed."}
          </DialogDescription>
        </DialogHeader>

        <div className="grid gap-4 sm:grid-cols-2">
          <div className="grid gap-1.5">
            <Label htmlFor="payment-direction">Activity</Label>
            <Select value={direction} onValueChange={(value) => setDirection(value as EconomicDirection)}>
              <SelectTrigger id="payment-direction"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="receipt">Payment received</SelectItem>
                <SelectItem value="shortpay">Write off balance</SelectItem>
                <SelectItem value="adjustment">Credit invoice</SelectItem>
              </SelectContent>
            </Select>
          </div>
          {direction === "receipt" ? <div className="grid gap-1.5">
            <Label htmlFor="payment-method">Method</Label>
            <Select value={method} onValueChange={(value) => setMethod(value as PaymentMethod)}>
              <SelectTrigger id="payment-method"><SelectValue /></SelectTrigger>
              <SelectContent>
                {PAYMENT_METHODS.map((value) => (
                  <SelectItem key={value} value={value}>{value.replaceAll("-", " ")}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div> : null}
          <div className="grid gap-1.5">
            <Label htmlFor="payment-amount">Amount (USD)</Label>
            <Input
              id="payment-amount"
              inputMode="decimal"
              autoFocus
              value={amount}
              onChange={(event) => setAmount(event.target.value)}
              aria-invalid={Boolean(amountError)}
              placeholder="0.00"
            />
            {amountError && amount.trim() !== "" ? <p className="text-xs text-danger">{amountError}</p> : null}
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="payment-date">{direction === "receipt" ? "Received on" : "Effective on"}</Label>
            <Input
              id="payment-date"
              type="date"
              value={receivedDate}
              onChange={(event) => setReceivedDate(event.target.value)}
            />
          </div>
          {direction === "receipt" ? (
            <div className="grid gap-1.5">
              <Label htmlFor="payment-fee">Processing fee (optional)</Label>
              <Input
                id="payment-fee"
                inputMode="decimal"
                value={fee}
                onChange={(event) => setFee(event.target.value)}
                aria-invalid={Boolean(feeError)}
                placeholder="0.00"
              />
              {feeError ? <p className="text-xs text-danger">{feeError}</p> : null}
            </div>
          ) : null}
          <div className="grid gap-1.5">
            <Label htmlFor="payment-reference">Reference / check # (optional)</Label>
            <Input
              id="payment-reference"
              value={reference}
              maxLength={120}
              onChange={(event) => setReference(event.target.value)}
            />
          </div>
          {direction === "shortpay" ? (
            <div className="grid gap-1.5 sm:col-span-2">
              <Label htmlFor="payment-shortpay-reason">Short-pay reason</Label>
              <Select value={reasonCode} onValueChange={(value) => setReasonCode(value as ShortPayReasonCode)}>
                <SelectTrigger id="payment-shortpay-reason"><SelectValue placeholder="Choose a reason" /></SelectTrigger>
                <SelectContent>
                  {SHORT_PAY_REASON_CODES.map((value) => (
                    <SelectItem key={value} value={value}>{value.replaceAll("-", " ")}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {reasonError ? <p className="text-xs text-danger">{reasonError}</p> : null}
            </div>
          ) : null}
          {direction !== "receipt" ? (
            <div className="grid gap-1.5 sm:col-span-2">
              <Label htmlFor="payment-notes">Reason (required)</Label>
              <Input
                id="payment-notes"
                value={notes}
                maxLength={direction === "adjustment" ? 984 : 1000}
                onChange={(event) => setNotes(event.target.value)}
              />
            </div>
          ) : null}
        </div>

        {reductionError ? <p role="alert" className="text-xs text-danger">{reductionError}</p> : null}
        {post.error ? (
          <p role="alert" className="rounded-md border border-danger/30 bg-danger-bg px-3 py-2 text-sm text-danger">
            {post.error.message}
          </p>
        ) : null}

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={post.isPending}>
            Cancel
          </Button>
          <Button onClick={() => void submit()} disabled={!valid || post.isPending}>
            {post.isPending ? "Posting…" : direction === "adjustment" ? "Confirm credit" : direction === "shortpay" ? "Confirm write-off" : "Post activity"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
