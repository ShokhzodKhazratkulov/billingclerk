"use client";

import * as React from "react";
import { Card } from "@/components/kit/card";
import { Badge } from "@/components/kit/badge";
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
import { PaymentPostDialog } from "@/components/billing/payment-post-dialog";
import { localCalendarDay, formatDateUTC } from "@/lib/date-utils";
import type { Load } from "@/lib/hooks/use-loads";
import {
  useCreateRemittanceBatch,
  useRemittanceBatch,
} from "@/lib/hooks/use-payments";
import { formatUSD } from "@/lib/money";
import { PAYMENT_METHODS, type PaymentMethod } from "@/lib/payments/payment-vocabulary";
import { receivableBalanceCents } from "@/lib/billing-view-helpers";

export interface RemittanceBatchViewProps {
  loads: readonly Load[];
}

export function RemittanceBatchView({ loads }: RemittanceBatchViewProps) {
  const createBatch = useCreateRemittanceBatch();
  const [expanded, setExpanded] = React.useState(false);
  const [batchId, setBatchId] = React.useState("");
  const [lookupId, setLookupId] = React.useState("");
  const [payerLabel, setPayerLabel] = React.useState("");
  const [batchReference, setBatchReference] = React.useState("");
  const [statedTotal, setStatedTotal] = React.useState("");
  const [receivedDate, setReceivedDate] = React.useState(() => localCalendarDay());
  const [method, setMethod] = React.useState<PaymentMethod>("ach");
  const [selectedLoadId, setSelectedLoadId] = React.useState<string | null>(null);
  const [postOpen, setPostOpen] = React.useState(false);
  const createRequestId = React.useRef(crypto.randomUUID());
  const batch = useRemittanceBatch(batchId || null);

  const invoiceLoads = React.useMemo(
    () => loads.filter((load) =>
      load.paymentMethod === "BILL" &&
      load.status !== "Cancelled" &&
      load.financials &&
      load.financials.invoiceStatus !== "Paid"
    ),
    [loads],
  );
  const selectedLoad = invoiceLoads.find((load) => load.id === selectedLoadId) ?? null;
  const activeReceiptCents = batch.data?.batch.payments.reduce(
    (sum, payment) => sum + (
      payment.direction === "receipt" && payment.voidedAt === null
        ? payment.amountCents
        : 0
    ),
    0,
  ) ?? 0;

  async function create() {
    if (!payerLabel.trim() || !statedTotal.trim() || createBatch.isPending) return;
    try {
      const result = await createBatch.mutateAsync({
        requestId: `billing-batch:${createRequestId.current}`,
        payerLabel: payerLabel.trim(),
        batchReference: batchReference.trim() || null,
        receivedDate,
        statedTotal,
        method,
      });
      setBatchId(result.batch.id);
      setLookupId(result.batch.id);
      createRequestId.current = crypto.randomUUID();
    } catch {
      // The form and inline error remain intact.
    }
  }

  return (
    <Card className="mb-4 gap-4 p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold">Remittance batches</h2>
          <p className="text-xs text-muted-foreground">Group a payer total, then allocate receipts to invoices.</p>
        </div>
        <Button type="button" variant="outline" size="sm" onClick={() => setExpanded((value) => !value)}>
          {expanded ? "Close batches" : "Open batches"}
        </Button>
      </div>

      {expanded ? (
        <div className="space-y-4 border-t pt-4">
          <div className="flex flex-col gap-2 sm:flex-row">
            <Input
              aria-label="Existing remittance batch ID"
              value={lookupId}
              onChange={(event) => setLookupId(event.target.value)}
              placeholder="Open an existing batch ID"
            />
            <Button
              type="button"
              variant="outline"
              disabled={!lookupId.trim()}
              onClick={() => setBatchId(lookupId.trim())}
            >
              Open
            </Button>
            {batchId ? (
              <Button type="button" variant="ghost" onClick={() => { setBatchId(""); setLookupId(""); }}>
                New batch
              </Button>
            ) : null}
          </div>

          {!batchId ? (
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
              <div className="grid gap-1"><Label htmlFor="batch-payer">Payer</Label><Input id="batch-payer" value={payerLabel} onChange={(event) => setPayerLabel(event.target.value)} /></div>
              <div className="grid gap-1"><Label htmlFor="batch-reference">Reference</Label><Input id="batch-reference" value={batchReference} onChange={(event) => setBatchReference(event.target.value)} /></div>
              <div className="grid gap-1"><Label htmlFor="batch-total">Stated total</Label><Input id="batch-total" inputMode="decimal" value={statedTotal} onChange={(event) => setStatedTotal(event.target.value)} placeholder="0.00" /></div>
              <div className="grid gap-1"><Label htmlFor="batch-date">Received</Label><Input id="batch-date" type="date" value={receivedDate} onChange={(event) => setReceivedDate(event.target.value)} /></div>
              <div className="grid gap-1">
                <Label htmlFor="batch-method">Method</Label>
                <Select value={method} onValueChange={(value) => setMethod(value as PaymentMethod)}>
                  <SelectTrigger id="batch-method"><SelectValue /></SelectTrigger>
                  <SelectContent>{PAYMENT_METHODS.map((value) => <SelectItem key={value} value={value}>{value.replaceAll("-", " ")}</SelectItem>)}</SelectContent>
                </Select>
              </div>
              <div className="sm:col-span-2 lg:col-span-5 flex items-center justify-between gap-3">
                {createBatch.error ? <p role="alert" className="text-xs text-danger">{createBatch.error.message}</p> : <span />}
                <Button type="button" onClick={() => void create()} disabled={!payerLabel.trim() || !statedTotal.trim() || createBatch.isPending}>
                  {createBatch.isPending ? "Creating…" : "Create batch"}
                </Button>
              </div>
            </div>
          ) : batch.isLoading ? (
            <p className="text-xs text-muted-foreground">Loading batch…</p>
          ) : batch.error ? (
            <p role="alert" className="text-sm text-danger">{batch.error.message}</p>
          ) : batch.data ? (
            <div className="space-y-3">
              <div className="flex flex-wrap items-start justify-between gap-3 rounded-md border bg-muted/20 p-3">
                <div>
                  <div className="flex items-center gap-2"><p className="font-medium">{batch.data.batch.payerLabel}</p><Badge variant="neutral">{batch.data.batch.status}</Badge></div>
                  <p className="text-xs text-muted-foreground">{batch.data.batch.batchReference || batch.data.batch.id} · {formatDateUTC(batch.data.batch.receivedDate)}</p>
                </div>
                <div className="text-right text-xs tabular-nums">
                  <p>Posted {formatUSD(activeReceiptCents)}</p>
                  <p className="text-muted-foreground">of {formatUSD(batch.data.batch.statedTotalCents)}</p>
                </div>
              </div>

              <div className="flex flex-col gap-2 sm:flex-row">
                <Select value={selectedLoadId} onValueChange={setSelectedLoadId}>
              <SelectTrigger aria-label="Choose an open invoice" className="sm:max-w-md"><SelectValue placeholder="Choose an open invoice" /></SelectTrigger>
                  <SelectContent>
                    {invoiceLoads.map((load) => (
                      <SelectItem key={load.id} value={load.id}>
                        {load.loadNumber || load.id} · {load.customerName} · {formatUSD(receivableBalanceCents(load))}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Button type="button" disabled={!selectedLoad} onClick={() => setPostOpen(true)}>Allocate receipt</Button>
              </div>

              {batch.data.batch.payments.length === 0 ? (
                <p className="text-xs text-muted-foreground">No receipts allocated yet.</p>
              ) : (
                <ul className="divide-y rounded-md border bg-card">
                  {batch.data.batch.payments.map((payment) => (
                    <li key={payment.id} className="flex items-center justify-between gap-3 px-3 py-2 text-xs">
                      <span>{payment.financials.load.loadNumber || payment.financials.load.id} · {payment.financials.load.customerName}</span>
                      <span className={payment.voidedAt ? "line-through text-muted-foreground" : "font-medium tabular-nums"}>{formatUSD(payment.amountCents)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          ) : null}
        </div>
      ) : null}

      <PaymentPostDialog
        open={postOpen}
        onOpenChange={setPostOpen}
        financialsId={selectedLoad?.financials?.id}
        grossCents={selectedLoad?.financials?.grossRate}
        invoiceAccessorialCents={selectedLoad?.financials?.invoiceAccessorialCents}
        paidAmountCents={selectedLoad?.financials?.paidAmountCents}
        writeOffCents={selectedLoad?.financials?.writeOffCents}
        loadLabel={selectedLoad?.loadNumber ?? selectedLoad?.id}
        remittanceBatchId={batchId || null}
      />
    </Card>
  );
}
