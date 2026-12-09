/**
 * Invoice reminder email content — the ONE builder both the server sender
 * (invoice-email.ts) and the preview surface use, so what the review dialog
 * shows is byte-identical to what transport sends (a drifted preview would be
 * worse than none). ZERO server imports — "use client" components import the
 * response types from here without dragging pg/db into the bundle (C-8).
 */
import { formatUSD } from "@/lib/money";
import { buildEmailContent, type EmailContent } from "@/lib/email-content";

/** The slice of the invoice VM the email needs — structural, so both the real
 *  InvoiceVM and tests satisfy it without importing the server-side VM type. */
export interface InvoiceEmailVm {
  invoiceNumber: string;
  company: { name: string };
  totalCents: number;
  dueDate: string | null;
  line: { description: string };
}

/** Matching plain-text/HTML content and attachment name; money
 *  via formatUSD over already-integer cents — no re-derivation. */
export function buildInvoiceEmailContent(vm: InvoiceEmailVm): EmailContent & { attachmentName: string } {
  return {
    ...buildEmailContent({
      subject: `Invoice ${vm.invoiceNumber} from ${vm.company.name}`,
      title: `Invoice ${vm.invoiceNumber}`,
      preview: `${vm.company.name} sent an invoice for ${formatUSD(vm.totalCents)}. The PDF is attached.`,
      blocks: [
        { kind: "paragraph", text: `${vm.company.name} sent you invoice ${vm.invoiceNumber}. The PDF is attached.` },
        { kind: "details", rows: [
          { label: "Invoice total", value: formatUSD(vm.totalCents) },
          { label: "Due date", value: vm.dueDate ?? "Not specified" },
          { label: "Load", value: vm.line.description },
        ] },
        { kind: "paragraph", text: "Review the attached invoice for a breakdown of charges. For questions or payment instructions, contact the company listed on the invoice." },
        { kind: "note", text: "If you’ve already paid, keep this invoice for your records." },
      ],
    }),
    attachmentName: `${vm.invoiceNumber}.pdf`,
  };
}

/** GET /api/invoices/email-preview response — what the review dialog renders. */
export interface InvoiceEmailPreviewResponse extends EmailContent {
  to: string;
  invoiceNumber: string | null;
  attachmentName: string;
}
