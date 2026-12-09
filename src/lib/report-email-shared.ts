/**
 * Report email content builder (P5 #31) — the ONE place the subject, body, and
 * attachment name are derived. The review dialog builds the preview from this
 * function in the browser and the send route builds the outbound email from
 * this SAME function on the server, so what the human approved is what sends,
 * byte-identical BY CONSTRUCTION (review-before-send law, P4 doctrine).
 *
 * Deliberately deterministic: no dates, no row counts — only the sanitized
 * report title, the mode, and the sender's email. Anything time- or
 * data-dependent would let the preview and the send drift between the human's
 * look and the click. (Row count is shown in the DIALOG, not the email body.)
 *
 * CLIENT-SAFE (C-8): the identity and presentation helpers have no server imports. A server import breaks the dialog's
 * bundle with "Can't resolve 'dns'/'fs'".
 */
import { HAULSPAN_IDENTITY } from "@/brand/identity";
import { buildEmailContent, type EmailContent } from "@/lib/email-content";

export interface ReportEmailVm {
  /** Sanitized display title (sanitizeReportTitle) — template/preset name or "Custom report". */
  reportTitle: string;
  mode: "rows" | "summary";
  /** The signed-in human who reviewed and sent it (session email). */
  senderEmail: string;
}

export interface ReportEmailContent extends EmailContent {
  attachmentName: string;
}

/**
 * Normalize a user-facing report title for use in a mail subject: control
 * chars/newlines stripped (a CR/LF in a subject is a header-injection attempt,
 * not a title), whitespace collapsed, length capped, empty → "Custom report".
 */
export function sanitizeReportTitle(raw: string | null | undefined): string {
  const cleaned = (raw ?? "")
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80)
    .trim();
  return cleaned || "Custom report";
}

/** CSV attachment filename from a title: lowercase slug, "report.csv" fallback. */
export function reportAttachmentName(reportTitle: string): string {
  const slug = reportTitle
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
  return `${slug || "report"}.csv`;
}

export function buildReportEmailContent(vm: ReportEmailVm): ReportEmailContent {
  const modeLine =
    vm.mode === "summary"
      ? "This summary includes gross revenue, carrier pay, and net totals for invoiced loads."
      : "This report lists individual loads and their selected details.";
  return {
    ...buildEmailContent({
      subject: `Report: ${vm.reportTitle}`,
      title: "Your report is attached",
      preview: `${vm.reportTitle}, reviewed and sent by ${vm.senderEmail}.`,
      blocks: [
        { kind: "paragraph", text: `${vm.senderEmail} shared “${vm.reportTitle}” from ${HAULSPAN_IDENTITY.webProductName}.` },
        { kind: "details", rows: [
          { label: "Report", value: vm.reportTitle },
          { label: "File format", value: "CSV spreadsheet" },
          { label: "Reviewed and sent by", value: vm.senderEmail },
        ] },
        { kind: "paragraph", text: modeLine },
        { kind: "paragraph", text: "Open the attached CSV in your spreadsheet app to review the report." },
      ],
    }),
    attachmentName: reportAttachmentName(vm.reportTitle),
  };
}
