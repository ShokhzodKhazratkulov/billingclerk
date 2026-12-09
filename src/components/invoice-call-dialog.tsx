"use client";

import { useState } from "react";
import { Button } from "@/components/kit/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/kit/dialog";
import { Input } from "@/components/kit/input";
import { Label } from "@/components/kit/label";
import { Textarea } from "@/components/kit/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/kit/select";
import type { InvoiceCallInput, InvoiceCallOutcome } from "@/lib/hooks/use-invoice-call";

const NO_OUTCOME = "none";

export function canSubmitInvoiceCall(
  note: string,
  outcome: InvoiceCallOutcome | undefined,
  promisedDate: string
): boolean {
  const length = note.trim().length;
  return length >= 1 && length <= 500 && (outcome !== "promise-to-pay" || promisedDate.length > 0);
}

export function InvoiceCallDialog({
  open,
  onOpenChange,
  loadId,
  loadLabel,
  isPending,
  onSubmit,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  loadId: string | null;
  loadLabel?: string | null;
  isPending: boolean;
  onSubmit: (input: InvoiceCallInput) => void;
}) {
  const [note, setNote] = useState("");
  const [outcome, setOutcome] = useState<InvoiceCallOutcome | undefined>();
  const [promisedDate, setPromisedDate] = useState("");

  const valid = canSubmitInvoiceCall(note, outcome, promisedDate);
  const submit = () => {
    if (!loadId || !valid) return;
    onSubmit({
      loadId,
      note: note.trim(),
      ...(outcome ? { outcome } : {}),
      ...(outcome === "promise-to-pay" ? { promisedDate } : {}),
    });
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        afterOpenChange={(nextOpen) => {
          if (nextOpen) return;
          setNote("");
          setOutcome(undefined);
          setPromisedDate("");
        }}
      >
        <DialogHeader>
          <DialogTitle>Log collection call</DialogTitle>
          <DialogDescription>
            {loadLabel ? `Load ${loadLabel}. ` : ""}Record what happened. A promise or dispute pauses automated AR follow-up.
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-4">
          <div className="grid gap-2">
            <Label htmlFor="invoice-call-note">Call note</Label>
            <Textarea
              id="invoice-call-note"
              value={note}
              maxLength={500}
              rows={4}
              onChange={(event) => setNote(event.target.value)}
              className="w-full resize-y rounded-md border border-input bg-transparent px-3 py-2 text-sm shadow-xs outline-none focus-visible:border-ring focus-visible:ring-ring focus-visible:ring-[3px]"
              placeholder="Who answered, what they said, and the next step"
            />
            <p className="text-right text-2xs tabular-nums text-muted-foreground">{note.length}/500</p>
          </div>
          <div className="grid gap-2">
            <Label htmlFor="invoice-call-outcome">Outcome (optional)</Label>
            <Select
              value={outcome ?? NO_OUTCOME}
              onValueChange={(value) => setOutcome(value === NO_OUTCOME ? undefined : value as InvoiceCallOutcome)}
            >
              <SelectTrigger id="invoice-call-outcome" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={NO_OUTCOME}>No outcome</SelectItem>
                <SelectItem value="promise-to-pay">Promise to pay</SelectItem>
                <SelectItem value="dispute">Dispute</SelectItem>
                <SelectItem value="no-answer">No answer</SelectItem>
              </SelectContent>
            </Select>
          </div>
          {outcome === "promise-to-pay" ? (
            <div className="grid gap-2">
              <Label htmlFor="invoice-call-promise-date">Promised payment date</Label>
              <Input
                id="invoice-call-promise-date"
                type="date"
                value={promisedDate}
                onChange={(event) => setPromisedDate(event.target.value)}
              />
            </div>
          ) : null}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={isPending}>
            Cancel
          </Button>
          <Button onClick={submit} disabled={!valid || isPending}>
            {isPending ? "Saving…" : "Save call log"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
