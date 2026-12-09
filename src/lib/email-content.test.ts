import { describe, expect, it } from "vitest";
import { buildEmailContent, plainEmailHtml } from "./email-content";
import { buildInvitationEmail } from "./invitation-email";
import { buildInvoiceEmailContent } from "./invoice-email-shared";
import { buildStatementEmailContent } from "./statement-email-content";

describe("transactional email presentation", () => {
  it("treats untrusted names, subjects and details as text, never markup", () => {
    const hostile = '<img src=x onerror="alert(1)"> & \'test\'';
    const content = buildEmailContent({ subject: hostile, preview: hostile, blocks: [
      { kind: "paragraph", text: hostile }, { kind: "note", text: hostile },
      { kind: "details", rows: [{ label: hostile, value: hostile }] },
      { kind: "list", items: [hostile] },
    ] });
    expect(content.body).toContain(hostile);
    expect(content.html).not.toContain("<img");
    expect(content.html).toContain("&lt;img src=x onerror=&quot;alert(1)&quot;&gt; &amp; &#39;test&#39;");
    expect(plainEmailHtml("Hello", "<script>alert(1)</script>\nSecond line")).toContain("&lt;script&gt;alert(1)&lt;/script&gt;<br>Second line");
  });

  it.each(["javascript:alert(1)", "data:text/html,test", "//evil.example", "http://example.com", "https://user:pass@example.com"])("rejects unsafe action URLs: %s", (url) => {
    expect(() => buildEmailContent({ subject: "Invitation", blocks: [{ kind: "action", label: "Join", url }] })).toThrow();
  });

  it("keeps the invitation token identical in the text, button and fallback link", () => {
    const link = "https://www.haulspan.app/accept-invite?token=abc_-123&next=%2F";
    const content = buildInvitationEmail({ email: "driver@example.com", invitedBy: "owner@example.com", role: "driver", link });
    expect(content.body).toContain(link);
    expect(content.html.match(/href="https:\/\/www\.haulspan\.app\/accept-invite\?token=abc_-123&amp;next=%2F"/g)).toHaveLength(2);
    for (const body of [content.body, content.html]) {
      expect(body).toContain("driver@example.com");
      expect(body).toContain("Continue with Google");
      expect(body).toContain("expires in 14 days");
      expect(body).toContain("Installing the app does not accept this company invitation.");
    }
    expect(content.html).not.toContain("testflight.apple.com");
  });

  it("gives office members browser instructions without promising driver app access", () => {
    const content = buildInvitationEmail({ email: "office@example.com", invitedBy: "owner@example.com", role: "dispatcher", link: "https://www.haulspan.app/accept-invite?token=abc" });
    expect(content.body).toContain("Your role: Dispatcher");
    expect(content.body).toContain("workspace in your browser");
    expect(content.body).not.toContain("TestFlight");
  });

  it("preserves canonical amounts in both alternatives and never implies payment was sent", () => {
    const content = buildStatementEmailContent({
      header: { company: { name: "Example Logistics" } },
      meta: { statementNumber: 42, workPeriodLabel: "September 7–13" },
      moneySummary: { netPayCents: 123456, payoutCents: 100001, closingBalanceCents: -23455 },
    });
    for (const body of [content.body, content.html]) {
      for (const amount of ["$1,234.56", "$1,000.01", "-$234.55"]) expect(body).toContain(amount);
      expect(body).toContain("This email does not confirm that a payment has been sent.");
    }
    const invoice = buildInvoiceEmailContent({ invoiceNumber: "INV-42", company: { name: "A & B" }, totalCents: 250050, dueDate: null, line: { description: "<North> → South" } });
    expect(invoice.body).toContain("Invoice total: $2,500.50");
    expect(invoice.body).toContain("Due date: Not specified");
    expect(invoice.html).toContain("A &amp; B");
    expect(invoice.html).toContain("&lt;North&gt;");
    expect(invoice.attachmentName).toBe("INV-42.pdf");
  });
});
