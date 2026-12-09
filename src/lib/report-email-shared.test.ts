import { describe, expect, it } from "vitest";
import {
  buildReportEmailContent,
  reportAttachmentName,
  sanitizeReportTitle,
} from "./report-email-shared";

describe("sanitizeReportTitle", () => {
  it("strips newlines and control chars (subject header-injection guard)", () => {
    expect(sanitizeReportTitle("Weekly\r\nBcc: evil@x.com")).toBe("Weekly Bcc: evil@x.com");
    expect(sanitizeReportTitle("a\u0000b\u001fc\u007fd")).toBe("a b c d");
  });

  it("collapses whitespace, trims, caps at 80 chars", () => {
    expect(sanitizeReportTitle("  Weekly   revenue  ")).toBe("Weekly revenue");
    expect(sanitizeReportTitle("x".repeat(200))).toHaveLength(80);
  });

  it("falls back to 'Custom report' for empty/null/whitespace", () => {
    expect(sanitizeReportTitle("")).toBe("Custom report");
    expect(sanitizeReportTitle(null)).toBe("Custom report");
    expect(sanitizeReportTitle("   \n\t  ")).toBe("Custom report");
  });
});

describe("reportAttachmentName", () => {
  it("slugs the title into a safe csv filename", () => {
    expect(reportAttachmentName("Weekly revenue")).toBe("weekly-revenue.csv");
    expect(reportAttachmentName("Q3 / P&L (draft)")).toBe("q3-p-l-draft.csv");
  });

  it("falls back to report.csv when nothing sluggable survives", () => {
    expect(reportAttachmentName("!!!")).toBe("report.csv");
  });
});

describe("buildReportEmailContent", () => {
  it("is deterministic from the vm alone — same vm, same bytes (preview == sent)", () => {
    const vm = { reportTitle: "Weekly revenue", mode: "summary" as const, senderEmail: "acct@org.com" };
    expect(buildReportEmailContent(vm)).toEqual(buildReportEmailContent(vm));
  });

  it("names the title, mode, and reviewing human", () => {
    const c = buildReportEmailContent({ reportTitle: "Unpaid invoices", mode: "rows", senderEmail: "a@o.com" });
    expect(c.subject).toBe("Report: Unpaid invoices");
    expect(c.body).toContain("“Unpaid invoices”");
    expect(c.body).toContain("from Haulspan Command.");
    expect(c.body).toContain("File format: CSV spreadsheet");
    expect(c.body).toContain("This report lists individual loads and their selected details.");
    expect(c.body).toContain("Reviewed and sent by: a@o.com");
    expect(c.attachmentName).toBe("unpaid-invoices.csv");
  });

  it("summary mode says what the numbers are", () => {
    const c = buildReportEmailContent({ reportTitle: "T", mode: "summary", senderEmail: "a@o.com" });
    expect(c.body).toContain("This summary includes gross revenue, carrier pay, and net totals for invoiced loads.");
  });
});
