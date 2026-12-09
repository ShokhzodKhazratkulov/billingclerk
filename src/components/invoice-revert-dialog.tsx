"use client";

import { useRef, useState, type RefObject } from "react";
import { toast } from "@/components/kit/toast";
import { Button } from "@/components/kit/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/kit/dialog";
import { Label } from "@/components/kit/label";
import { Textarea } from "@/components/kit/textarea";
import { useInvoiceVoid } from "@/lib/hooks/use-invoice-void";
import type { Load } from "@/lib/hooks/use-loads";
import { isVoidableInvoiceStatus } from "@/lib/invoice-status";

const REASON_MAX = 300;

export function canRevertInvoice(status: string | null | undefined): boolean {
  return isVoidableInvoiceStatus(status);
}

export function invoiceRevertConfirmation(load: Pick<Load, "id" | "loadNumber" | "financials">) {
  const label = load.loadNumber ?? load.id;
  const invoice = load.financials?.invoiceNumber ?? "the current invoice number";
  return {
    title: `Void invoice for load ${label}?`,
    body: `This voids ${invoice} locally, clears its current number and sends load ${label} back to un-billed. Delivered-not-billed will pick it up. Invoices with posted payments or adjustments must use an explicit credit/write-off or posting reversal first. No cash is refunded. This does not void an existing QuickBooks invoice or retract email already sent; handle those separately.`,
  };
}

export function InvoiceRevertDialog({
  load,
  open,
  onClose,
}: {
  load: Load | null;
  open: boolean;
  onClose: () => void;
}) {
  // Keep the outer Ant Modal mounted through its leave motion so it can
  // restore trigger focus. The hook-owning form is deliberately absent while
  // no load is selected: a closed board must not require React Query merely
  // because this focus-restoration shell exists.
  const mutationPending = useRef(false);
  const description = load
    ? invoiceRevertConfirmation(load)
    : { title: "Void invoice?", body: "Review the invoice before voiding it." };

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && !mutationPending.current) onClose();
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{description.title}</DialogTitle>
          <DialogDescription>{description.body}</DialogDescription>
        </DialogHeader>
        {load ? (
          <InvoiceRevertForm
            load={load}
            onClose={onClose}
            mutationPendingRef={mutationPending}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function InvoiceRevertForm({
  load,
  onClose,
  mutationPendingRef,
}: {
  load: Load;
  onClose: () => void;
  mutationPendingRef: RefObject<boolean>;
}) {
  const [reason, setReason] = useState("");
  const revertInvoice = useInvoiceVoid();
  const trimmedReason = reason.trim();
  const valid = trimmedReason.length >= 1 && trimmedReason.length <= REASON_MAX;
  // Copy previously ONLY shown inside a second confirm() popup — now the
  // dialog's own description, so the consequence (un-billed, doesn't touch
  // QBO/sent email) is still visible without a redundant extra step. The
  // required reason field below is the deliberate-action barrier; a typed
  // reason IS the confirmation.
  const submit = () => {
    if (!valid) return;
    mutationPendingRef.current = true;
    revertInvoice.mutate({ loadId: load.id, expectedInvoiceNumber: load.financials?.invoiceNumber ?? null, reason: trimmedReason }, {
      onSuccess: () => {
        mutationPendingRef.current = false;
        onClose();
        toast.success("Invoice voided locally; the load is unbilled.");
      },
      onError: (error) => {
        mutationPendingRef.current = false;
        toast.error(error.message);
      },
    });
  };

  return (
    <>
      <div className="grid gap-2">
        <Label htmlFor="invoice-revert-reason">Reason</Label>
        <Textarea
          id="invoice-revert-reason"
          value={reason}
          maxLength={REASON_MAX}
          rows={4}
          onChange={(event) => setReason(event.target.value)}
          className="w-full resize-y rounded-md border border-input bg-transparent px-3 py-2 text-sm shadow-xs outline-none focus-visible:border-ring focus-visible:ring-ring focus-visible:ring-[3px]"
          placeholder="Why is this invoice being voided?"
        />
        <p className="text-right text-2xs tabular-nums text-muted-foreground">{reason.length}/{REASON_MAX}</p>
      </div>
      <DialogFooter>
        <Button variant="outline" onClick={onClose} disabled={revertInvoice.isPending}>Cancel</Button>
        <Button variant="destructive" onClick={submit} disabled={!valid || revertInvoice.isPending}>
          {revertInvoice.isPending ? "Voiding…" : "Confirm void"}
        </Button>
      </DialogFooter>
    </>
  );
}
