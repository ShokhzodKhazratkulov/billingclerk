/**
 * Reminder review dialog — the render states and the send guard, tested
 * portal-free via the exported InvoiceReminderPreviewBody (Radix DialogContent
 * portals render nothing under renderToStaticMarkup, so the body is the
 * testable unit — same recipe as the other dialog helpers).
 */
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { InvoiceReminderPreviewBody, canSendReminder } from "@/components/invoice-reminder-dialog";
import type { InvoiceEmailPreviewResponse } from "@/lib/invoice-email-shared";

const PREVIEW: InvoiceEmailPreviewResponse = {
  to: "ap@broker.example",
  subject: "Invoice INV-42 from Acme",
  body: "Please find attached invoice INV-42 from Acme.\n\nAmount due: $2,500.50\n\nThank you.",
  html: "<!doctype html><html><body><h1>Designed invoice preview</h1></body></html>",
  invoiceNumber: "INV-42",
  attachmentName: "INV-42.pdf",
};

function body(props: Partial<Parameters<typeof InvoiceReminderPreviewBody>[0]> = {}) {
  return renderToStaticMarkup(
    React.createElement(InvoiceReminderPreviewBody, {
      loadId: "load-1",
      isPending: false,
      errorMessage: null,
      data: PREVIEW,
      ...props,
    })
  );
}

describe("InvoiceReminderPreviewBody", () => {
  it("renders the exact To / Subject / Body / attachment the send would use", () => {
    const html = body();
    expect(html).toContain("ap@broker.example");
    expect(html).toContain("Invoice INV-42 from Acme");
    expect(html).toContain("Amount due: $2,500.50");
    expect(html).toContain("INV-42.pdf");
    expect(html).toContain("/api/invoices/document?loadId=load-1");
    expect(html).toContain('srcDoc="&lt;!doctype html&gt;');
    expect(html).toContain("Designed invoice preview");
    expect(html).toContain('sandbox=""');
    expect(html).not.toContain("allow-scripts");
    expect(html).not.toContain("allow-same-origin");
  });

  it("renders the blocked reason instead of a preview when the fetch errored", () => {
    const html = body({ errorMessage: "Confirm this broker email in the Contact Book before sending an invoice.", data: undefined });
    expect(html).toContain("This reminder can’t be sent yet.");
    expect(html).toContain("Confirm this broker email in the Contact Book");
    expect(html).not.toContain("ap@broker.example");
  });

  it("renders the loading state while the preview is in flight", () => {
    const html = body({ isPending: true, data: undefined });
    expect(html).toContain("Preparing the email preview…");
  });
});

describe("canSendReminder", () => {
  it("allows send ONLY with a loaded preview and no in-flight send", () => {
    expect(canSendReminder(PREVIEW, false)).toBe(true);
    expect(canSendReminder(undefined, false)).toBe(false); // no preview seen → no send
    expect(canSendReminder(PREVIEW, true)).toBe(false); // double-click guard
    expect(canSendReminder(undefined, true)).toBe(false);
    expect(canSendReminder({ ...PREVIEW, html: "" }, false)).toBe(false);
  });

  it("blocks an incomplete preview with a recovery path", () => {
    expect(body({ data: { ...PREVIEW, html: "" } })).toContain("Close this dialog and try again.");
  });
});
