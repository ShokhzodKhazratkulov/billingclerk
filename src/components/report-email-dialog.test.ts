/**
 * Report email review dialog (P5 #31) — the preview body and the send guard,
 * tested portal-free via the exported ReportEmailPreviewBody (same recipe as
 * InvoiceReminderPreviewBody).
 */
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  ReportEmailPreviewBody,
  buildReportEmailPayload,
  canSendReportEmail,
  isPlausibleEmail,
  type EmailableReport,
} from "@/components/report-email-dialog";
import { buildReportEmailContent } from "@/lib/report-email-shared";

const REPORT: EmailableReport = {
  title: "Weekly revenue",
  mode: "summary",
  count: 4,
  fields: ["loadNumber", "rate"],
  filters: { deliveredFrom: "2026-07-13", deliveredTo: "2026-07-19" },
  groupBy: ["customer"],
};

function body(report: EmailableReport = REPORT) {
  return renderToStaticMarkup(
    React.createElement(ReportEmailPreviewBody, { report, senderEmail: "acct@org.com" })
  );
}

describe("ReportEmailPreviewBody", () => {
  it("renders the exact subject/body/attachment the send builder produces", () => {
    const html = body();
    const content = buildReportEmailContent({
      reportTitle: "Weekly revenue",
      mode: "summary",
      senderEmail: "acct@org.com",
    });
    expect(html).toContain(content.subject);
    expect(html).toContain("Reviewed and sent by: acct@org.com");
    expect(html).toContain(content.attachmentName);
    expect(html).toContain("4 groups in your preview");
    expect(html).toContain('srcDoc="&lt;!doctype html&gt;');
    expect(html).toContain("Your report is attached");
    expect(html).toContain('sandbox=""');
    expect(html).toContain("Text version");
  });

  it("row-mode copy counts rows and flags a capped preview", () => {
    const html = body({ ...REPORT, mode: "rows", count: 5000, truncated: true, groupBy: undefined });
    expect(html).toContain("5000 rows in your preview");
    expect(html).toContain("capped");
    expect(html).toContain("This report lists individual loads and their selected details.");
  });

  it("sanitizes a hostile title before it reaches the previewed subject", () => {
    const html = body({ ...REPORT, title: "X\r\nBcc: evil@x.com" });
    expect(html).toContain("Report: X Bcc: evil@x.com");
    expect(html).not.toContain("\r");
  });
});

describe("send guard", () => {
  it("canSendReportEmail needs a plausible recipient and no in-flight send", () => {
    expect(canSendReportEmail("boss@org.com", false)).toBe(true);
    expect(canSendReportEmail("boss@org.com", true)).toBe(false); // double-click guard
    expect(canSendReportEmail("nope", false)).toBe(false);
    expect(canSendReportEmail("", false)).toBe(false);
  });

  it("isPlausibleEmail is a shape check, not a validator (server re-validates)", () => {
    expect(isPlausibleEmail(" a@b.co ")).toBe(true);
    expect(isPlausibleEmail("a b@c.co")).toBe(false);
    expect(isPlausibleEmail("a@b")).toBe(false);
  });
});

describe("buildReportEmailPayload (F9 — the POST body is pinned)", () => {
  it("sends the LAST-RUN config verbatim with trimmed to, sanitized title, and the caller's requestId", () => {
    const payload = buildReportEmailPayload(
      { ...REPORT, title: "  Weekly\r\nrevenue  " },
      "  boss@org.com  ",
      "req-fixed-1"
    );
    expect(payload).toEqual({
      fields: REPORT.fields,       // lastRun's fields — never live builder state
      filters: REPORT.filters,     // lastRun's filters
      groupBy: REPORT.groupBy,     // lastRun's dims
      to: "boss@org.com",
      title: "Weekly revenue",
      requestId: "req-fixed-1",
    });
    // Same references, not lookalikes — a rewire to live state would break this.
    expect(payload.fields).toBe(REPORT.fields);
    expect(payload.filters).toBe(REPORT.filters);
  });
});
