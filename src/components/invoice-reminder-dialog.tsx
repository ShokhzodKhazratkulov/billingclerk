"use client";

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
import { useInvoiceEmailPreview, useResendInvoice } from "@/lib/hooks/use-invoice-resend";
import type { InvoiceEmailPreviewResponse } from "@/lib/invoice-email-shared";
import type { Load } from "@/lib/hooks/use-loads";
import { EmailContentPreview } from "@/components/email-content-preview";

/** Send is possible ONLY with a loaded preview and no in-flight send — the
 *  human must have had the exact email in front of them. */
export function canSendReminder(
  data: InvoiceEmailPreviewResponse | undefined,
  sending: boolean
): boolean {
  return Boolean(data?.html) && !sending;
}

/**
 * The three review states, portal-free so tests can render them directly:
 * loading, blocked-with-reason (unconfirmed OCR email / no email / un-billed /
 * email opted out), and the full preview (To / Subject / Body / attachment).
 */
export function InvoiceReminderPreviewBody({
  loadId,
  isPending,
  errorMessage,
  data,
}: {
  loadId: string;
  isPending: boolean;
  errorMessage: string | null;
  data: InvoiceEmailPreviewResponse | undefined;
}) {
  if (isPending) {
    return <p className="text-sm text-muted-foreground">Preparing the email preview…</p>;
  }
  if (errorMessage !== null) {
    return (
      <div className="rounded-md border border-warning/40 bg-warning-bg p-3 text-sm">
        <p className="font-medium">This reminder can’t be sent yet.</p>
        <p className="mt-1 text-muted-foreground">{errorMessage}</p>
      </div>
    );
  }
  if (!data) return null;
  if (!data.html) {
    return <p className="text-sm text-muted-foreground">The email preview is incomplete. Close this dialog and try again.</p>;
  }
  return (
    <dl className="grid gap-3 text-sm">
      <div>
        <dt className="text-2xs uppercase tracking-wide text-muted-foreground">To</dt>
        <dd className="mt-0.5 font-medium break-all">{data.to}</dd>
      </div>
      <div>
        <dt className="text-2xs uppercase tracking-wide text-muted-foreground">Subject</dt>
        <dd className="mt-0.5 font-medium">{data.subject}</dd>
      </div>
      <div>
        <dt className="text-2xs uppercase tracking-wide text-muted-foreground">Body</dt>
        <dd className="mt-1">
          <EmailContentPreview content={data} />
        </dd>
      </div>
      <div>
        <dt className="text-2xs uppercase tracking-wide text-muted-foreground">Attachment</dt>
        <dd className="mt-0.5">
          {data.attachmentName}
          {" · "}
          <a
            href={`/api/invoices/document?loadId=${encodeURIComponent(loadId)}`}
            target="_blank"
            rel="noreferrer"
            className="underline underline-offset-2 hover:text-primary"
          >
            View invoice
          </a>
        </dd>
      </div>
    </dl>
  );
}

/**
 * Review-before-send for the manual invoice reminder. NOTHING sends until a
 * human has seen the exact recipient, subject, body, and attachment and
 * pressed Send — the preview comes from the same builder the transport uses,
 * so approved == sent. A blocked load renders the real reason, never a button.
 */
export function InvoiceReminderDialog({
  load,
  open,
  onClose,
}: {
  load: Load | null;
  open: boolean;
  onClose: () => void;
}) {
  const preview = useInvoiceEmailPreview(load?.id ?? null);
  const resendInvoice = useResendInvoice();
  const label = load?.loadNumber ?? load?.id ?? "invoice";

  const send = () => {
    if (!load || !canSendReminder(preview.data, resendInvoice.isPending)) return;
    resendInvoice.mutate(load.id, {
      onSuccess: (result) => {
        onClose();
        toast.success(
          result.duplicate ? "This reminder request was already processed." : "Invoice reminder sent."
        );
      },
      onError: (error) => toast.error(error.message),
    });
  };

  return (
    <Dialog open={open} onOpenChange={(nextOpen) => { if (!nextOpen && !resendInvoice.isPending) onClose(); }}>
      <DialogContent className="sm:max-w-2xl max-h-[90dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Review reminder email</DialogTitle>
          <DialogDescription>
            Nothing is sent yet — this is exactly what the broker for load {label} will receive.
          </DialogDescription>
        </DialogHeader>
        <InvoiceReminderPreviewBody
          loadId={load?.id ?? ""}
          isPending={preview.isPending}
          errorMessage={preview.isError ? preview.error.message : null}
          data={preview.data}
        />
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={resendInvoice.isPending}>Cancel</Button>
          <Button
            onClick={send}
            disabled={!canSendReminder(preview.data, resendInvoice.isPending)}
          >
            {resendInvoice.isPending ? "Sending…" : "Send email"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
