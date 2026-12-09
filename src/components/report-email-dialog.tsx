"use client";

/**
 * Review-before-send for report email delivery (P5 #31, P4 doctrine). NOTHING
 * sends until the human has seen the exact recipient, subject, body, and
 * attachment name and pressed Send. The preview is built by the SAME pure
 * buildReportEmailContent the server uses at send time, so approved == sent
 * byte-identical by construction; the CSV itself is re-generated server-side
 * from the same report config the preview ran (the client never uploads data).
 */
import { useRef, useState } from "react";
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
import { Input } from "@/components/kit/input";
import { useMe } from "@/lib/hooks/use-me";
import { useSendReportEmail } from "@/lib/hooks/use-report-email";
import {
  buildReportEmailContent,
  sanitizeReportTitle,
} from "@/lib/report-email-shared";
import type { ReportFilters } from "@/lib/report-fields";
import { EmailContentPreview } from "@/components/email-content-preview";

/** The last RUN report — what the email will contain. Captured at run time so
 *  the dialog can never email a config the human hasn't seen results for. */
export interface EmailableReport {
  title: string;
  mode: "rows" | "summary";
  /** Rows/groups in the preview the human is looking at (dialog copy only —
   *  deliberately NOT part of the email body, which must stay deterministic). */
  count: number;
  truncated?: boolean;
  fields: string[];
  filters: ReportFilters;
  groupBy?: string[];
}

/** Light client-side shape check; the server re-validates with zod. */
export function isPlausibleEmail(value: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim());
}

/** Send needs a plausible recipient and no in-flight send. */
export function canSendReportEmail(to: string, sending: boolean): boolean {
  return isPlausibleEmail(to) && !sending;
}

/**
 * The exact POST body the dialog sends (gatekeep F9 — pinned by test): the
 * LAST-RUN config (never live builder state), trimmed recipient, sanitized
 * title, and the caller's per-dialog-open requestId (F7).
 */
export function buildReportEmailPayload(
  report: EmailableReport,
  to: string,
  requestId: string
): {
  fields: string[];
  filters: ReportFilters;
  groupBy?: string[];
  to: string;
  title: string;
  requestId: string;
} {
  return {
    fields: report.fields,
    filters: report.filters,
    groupBy: report.groupBy,
    to: to.trim(),
    title: sanitizeReportTitle(report.title),
    requestId,
  };
}

/**
 * The reviewable content, portal-free so tests render it directly (Radix
 * DialogContent portals render nothing under renderToStaticMarkup — same
 * recipe as InvoiceReminderPreviewBody).
 */
export function ReportEmailPreviewBody({
  report,
  senderEmail,
}: {
  report: EmailableReport;
  senderEmail: string;
}) {
  const content = buildReportEmailContent({
    reportTitle: sanitizeReportTitle(report.title),
    mode: report.mode,
    senderEmail,
  });
  const unit = report.mode === "summary" ? "group" : "row";
  return (
    <dl className="grid gap-3 text-sm">
      <div>
        <dt className="text-2xs uppercase tracking-wide text-muted-foreground">Subject</dt>
        <dd className="mt-0.5 font-medium">{content.subject}</dd>
      </div>
      <div>
        <dt className="text-2xs uppercase tracking-wide text-muted-foreground">Body</dt>
        <dd className="mt-1">
          <EmailContentPreview content={content} />
        </dd>
      </div>
      <div>
        <dt className="text-2xs uppercase tracking-wide text-muted-foreground">Attachment</dt>
        <dd className="mt-0.5">
          {content.attachmentName}
          {" · "}
          <span className="text-muted-foreground">
            {report.count} {unit}
            {report.count === 1 ? "" : "s"} in your preview
            {report.truncated ? " (capped — the attachment is capped the same way)" : ""}
          </span>
        </dd>
      </div>
    </dl>
  );
}

export function ReportEmailDialog({
  report,
  open,
  onClose,
}: {
  report: EmailableReport;
  open: boolean;
  onClose: () => void;
}) {
  const { data: me } = useMe();
  const senderEmail = me?.email ?? "";
  // Default recipient = the reviewing human themself ("email me this report");
  // editable for sending to the owner/accountant. /api/me may still be loading
  // at mount (gatekeep L1/F3), so the default is DERIVED, not state-synced:
  // null = untouched → follow senderEmail as it loads; any keystroke pins it.
  const [to, setTo] = useState<string | null>(null);
  const toValue = to ?? senderEmail;
  const send = useSendReportEmail();
  // ONE requestId per dialog open (F7): two clicks that slip past isPending
  // carry the same key and collapse server-side to a single send.
  const requestIdRef = useRef<string>(crypto.randomUUID());

  const submit = () => {
    if (!senderEmail || !canSendReportEmail(toValue, send.isPending)) return;
    send.mutate(
      buildReportEmailPayload(report, toValue, requestIdRef.current),
      {
        onSuccess: (result) => {
          onClose();
          toast.success(
            result.duplicate ? "This email request was already processed." : "Report emailed."
          );
        },
        onError: (error) => toast.error(error.message),
      }
    );
  };

  return (
    <Dialog open={open} onOpenChange={(nextOpen) => { if (!nextOpen && !send.isPending) onClose(); }}>
      <DialogContent
        className="sm:max-w-2xl max-h-[90dvh] overflow-y-auto"
        afterOpenChange={(nextOpen) => {
          if (nextOpen) return;
          setTo(null);
          requestIdRef.current = crypto.randomUUID();
        }}
      >
        <DialogHeader>
          <DialogTitle>Review report email</DialogTitle>
          <DialogDescription>
            Nothing is sent yet — this is exactly what the recipient will receive.
          </DialogDescription>
        </DialogHeader>
        <label htmlFor="report-email-to" className="space-y-1.5 block text-sm">
          <span className="text-2xs uppercase tracking-wide text-muted-foreground">To</span>
          <Input
            id="report-email-to"
            type="email"
            value={toValue}
            onChange={(e) => setTo(e.target.value)}
            placeholder="name@company.com"
            aria-label="Recipient email"
            className="h-9"
          />
        </label>
        {/* No preview until the session identity is loaded — the previewed
            "Reviewed and sent by" line must be the SAME one the server will
            send (byte-identical law), never a blank placeholder. */}
        {senderEmail ? (
          <ReportEmailPreviewBody report={report} senderEmail={senderEmail} />
        ) : (
          <p className="text-sm text-muted-foreground">Preparing the email preview…</p>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={send.isPending}>Cancel</Button>
          <Button onClick={submit} disabled={!senderEmail || !canSendReportEmail(toValue, send.isPending)}>
            {send.isPending ? "Sending…" : "Send email"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
