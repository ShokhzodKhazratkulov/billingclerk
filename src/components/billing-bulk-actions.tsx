"use client";

/**
 * The AR bulk bar (Wave D, REF §4.1 BORROW 12) over the billing table's
 * selection. Every action calls the EXISTING per-invoice server transition
 * one load at a time (resend, call log, invoice batch) — there is no bulk
 * endpoint and nothing here writes a status (C-2). Eligibility comes from
 * ar-worklist.ts, the same rule the single-row affordances use.
 */
import * as React from "react";
import { Modal, Select as AntdSelect } from "antd";
import { Button, KitButton } from "@/components/kit/button";
import { Textarea } from "@/components/kit/textarea";
import { toast } from "@/components/kit/toast";
import { useConfirm } from "@/components/kit/confirm";
import { arExportCsv, bulkEligibility, summarizeBulk, type BulkOutcome } from "@/lib/ar-worklist";
import { INVOICE_BATCH_CAP, summarizeInvoiceBatch } from "@/lib/invoice-batch-shared";
import { useGenerateInvoiceBatch } from "@/lib/hooks/use-invoice-batch";
import { useLogInvoiceCall, type InvoiceCallOutcome } from "@/lib/hooks/use-invoice-call";
import { useResendInvoice } from "@/lib/hooks/use-invoice-resend";
import type { Load } from "@/lib/hooks/use-loads";
import { downloadCsv } from "@/lib/table-export";

const OUTCOMES: Array<{ value: InvoiceCallOutcome; label: string }> = [{ value: "no-answer", label: "No answer" }, { value: "promise-to-pay", label: "Promise to pay" }, { value: "dispute", label: "Dispute" }];

function CallDialog({ loads, onClose }: { loads: Load[]; onClose: () => void }) {
  const [note, setNote] = React.useState("");
  const [outcome, setOutcome] = React.useState<InvoiceCallOutcome>("no-answer");
  const [busy, setBusy] = React.useState(false);
  const log = useLogInvoiceCall();
  const submit = async () => {
    if (note.trim().length === 0) { toast.error("Say what was discussed."); return; }
    setBusy(true);
    const o: BulkOutcome = { done: 0, skipped: 0, failed: 0, duplicates: 0 };
    for (const l of loads) {
      try { await log.mutateAsync({ loadId: l.id, note: note.trim(), outcome }); o.done += 1; } catch { o.failed += 1; }
    }
    setBusy(false);
    toast.success(summarizeBulk("calls logged", o));
    onClose();
  };
  return (
    <Modal title={`Log a call on ${loads.length} invoice${loads.length === 1 ? "" : "s"}`} open onCancel={onClose} width={480} destroyOnHidden keyboard={false}
      wrapProps={{ onKeyDown: (e: React.KeyboardEvent) => { if (e.key !== "Escape") return; e.stopPropagation(); onClose(); } }}
      footer={[<KitButton key="c" variant="outline" onClick={onClose}>Cancel</KitButton>, <KitButton key="s" onClick={() => void submit()} isLoading={busy}>Log call</KitButton>]}>
      <div className="space-y-3">
        <p className="text-xs text-muted-foreground">The same note and outcome are logged on each selected invoice, one at a time, through the existing call log. A promise or dispute pauses the AR agent for that broker exactly as a single call would.</p>
        <AntdSelect value={outcome} onChange={(v) => setOutcome(v)} className="h-9 w-full" options={OUTCOMES} aria-label="Outcome" />
        <Textarea value={note} onChange={(e) => setNote(e.target.value)} rows={3} placeholder="Spoke with AP; remit expected Friday" aria-label="Call note" />
      </div>
    </Modal>
  );
}

export function BillingBulkActions({ selected, clear, canGenerate }: { selected: Load[]; clear: () => void; canGenerate: boolean }) {
  const batch = useGenerateInvoiceBatch();
  const resend = useResendInvoice();
  const confirm = useConfirm();
  const [calling, setCalling] = React.useState(false);
  const [resending, setResending] = React.useState(false);
  const eligible = React.useMemo(() => bulkEligibility(selected), [selected]);

  const exportSelected = () => {
    downloadCsv(arExportCsv(selected), "ar-selected");
    toast.success(`Exported ${selected.length} selected`);
    clear();
  };

  const resendAll = async () => {
    const ok = await confirm({
      title: `Resend ${eligible.resend.length} invoice${eligible.resend.length === 1 ? "" : "s"}?`,
      body: `Each broker gets its invoice email again through the normal resend path. ${selected.length - eligible.resend.length} of the selected loads are not eligible (no invoice yet, or already paid).`,
      confirmLabel: "Resend",
    });
    if (!ok) return;
    setResending(true);
    const o: BulkOutcome = { done: 0, skipped: selected.length - eligible.resend.length, failed: 0, duplicates: 0 };
    for (const l of eligible.resend) {
      try { const r = await resend.mutateAsync(l.id); if (r.duplicate) o.duplicates += 1; else if (r.sent) o.done += 1; else o.failed += 1; } catch { o.failed += 1; }
    }
    setResending(false);
    toast.success(summarizeBulk("resent", o));
    clear();
  };

  const generate = () => {
    if (selected.length > INVOICE_BATCH_CAP) { toast.error(`Select at most ${INVOICE_BATCH_CAP} loads per invoice batch.`); return; }
    batch.mutate(selected.map((load) => load.id), {
      onSuccess: (result) => { toast.success(summarizeInvoiceBatch(result)); clear(); },
      onError: (error) => toast.error(error.message),
    });
  };

  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button type="button" variant="outline" size="sm" className="h-8 text-xs" onClick={exportSelected}>Export selected</Button>
      <Button type="button" variant="outline" size="sm" className="h-8 text-xs" onClick={() => void resendAll()} disabled={eligible.resend.length === 0 || resending}>
        {resending ? "Resending…" : `Resend invoices (${eligible.resend.length})`}
      </Button>
      <Button type="button" variant="outline" size="sm" className="h-8 text-xs" onClick={() => setCalling(true)} disabled={eligible.call.length === 0}>
        Log a call ({eligible.call.length})
      </Button>
      {canGenerate && (
        <Button type="button" size="sm" className="h-8 text-xs" onClick={generate} disabled={batch.isPending}>
          {batch.isPending ? "Generating…" : "Generate invoices for selected"}
        </Button>
      )}
      {calling ? <CallDialog loads={eligible.call} onClose={() => { setCalling(false); clear(); }} /> : null}
    </div>
  );
}
