import { describe, it, expect, vi, beforeEach } from "vitest";
import type { InvoiceVM } from "@/lib/invoice-document";

// Mock every collaborator so sendInvoiceEmail's ORCHESTRATION + GATES are what's
// under test (not the real DB read / renderer / mailer). Each is a fresh spy per
// test via beforeEach reset.
const readInvoiceForLoad = vi.fn();
const renderInvoicePdf = vi.fn();
const sendEmail = vi.fn();
const invoiceEmailEnabled = vi.fn();
const captureError = vi.fn();

vi.mock("@/lib/invoice-read", () => ({
  readInvoiceForLoad: (...a: unknown[]) => readInvoiceForLoad(...a),
}));
vi.mock("@/lib/pdf/invoice-pdf", () => ({
  renderInvoicePdf: (...a: unknown[]) => renderInvoicePdf(...a),
}));
vi.mock("@/lib/email", () => ({
  sendEmail: (...a: unknown[]) => sendEmail(...a),
}));
vi.mock("@/lib/delivery-prefs", () => ({
  invoiceEmailEnabled: (...a: unknown[]) => invoiceEmailEnabled(...a),
}));
vi.mock("@/lib/observe", () => ({
  captureError: (...a: unknown[]) => captureError(...a),
}));

import { readInvoiceEmailPreview, sendInvoiceEmail, sendInvoiceEmailWithIdentity } from "./invoice-email";

const VM: InvoiceVM = {
  company: {
    name: "Acme Logistics LLC",
    address: null, phone: null, usDot: null, mcNumber: null, remitTo: null,
    hasLogo: false, logoVersion: null,
  },
  billTo: { name: "Broker Freight Co", address: null, email: "ap@brokerfreight.example" },
  invoiceNumber: "INV-202607-0001",
  invoiceDate: "2026-07-01",
  dueDate: "2026-07-31",
  status: "Invoiced",
  line: {
    description: "Chicago, IL → Dallas, TX (load 42)",
    vehicle: null, pickupDate: null, deliveryDate: null,
    amountCents: 250050,
  },
  totalCents: 250050,
};

/** A readInvoiceForLoad "ok" result with a trusted (manual) recipient. */
function okRead(over: Partial<{ recipientEmail: string | null; recipientSource: string | null }> = {}) {
  return {
    status: "ok" as const,
    vm: VM,
    invoiceNumber: "INV-202607-0001",
    recipientEmail: "ap@brokerfreight.example",
    recipientSource: "manual" as string | null,
    ...over,
  };
}

const PDF = Buffer.from("%PDF-1.7 fake bytes");

describe("sendInvoiceEmail", () => {
  beforeEach(() => {
    readInvoiceForLoad.mockReset();
    renderInvoicePdf.mockReset();
    sendEmail.mockReset();
    invoiceEmailEnabled.mockReset();
    captureError.mockReset();
    // Defaults for the happy path — individual tests override.
    invoiceEmailEnabled.mockResolvedValue(true);
    readInvoiceForLoad.mockResolvedValue(okRead());
    renderInvoicePdf.mockResolvedValue(PDF);
    // sendEmail now returns { ok, messageId } (R1); sendInvoiceEmail reads .ok.
    sendEmail.mockResolvedValue({ ok: true, messageId: null, attempted: true, ambiguous: false });
  });

  it("happy path: renders the PDF and emails it to the broker with the invoice-number filename", async () => {
    const ok = await sendInvoiceEmail("org1", "load1");
    expect(ok).toBe(true);

    // The renderer got the exact VM from the shared read.
    expect(renderInvoicePdf).toHaveBeenCalledWith(VM);

    // Recipient, subject, and attachment (filename + the EXACT buffer, passed
    // through untouched) are what we asserted.
    expect(sendEmail).toHaveBeenCalledTimes(1);
    const [to, subject, body, options] = sendEmail.mock.calls[0];
    expect(options.orgId).toBe("org1");
    expect(to).toBe("ap@brokerfreight.example");
    expect(subject).toBe("Invoice INV-202607-0001 from Acme Logistics LLC");
    expect(body).toContain("$2,500.50"); // formatUSD over the VM's integer cents
    expect(body).toContain("2026-07-31"); // due date
    expect(body).toContain("Chicago, IL → Dallas, TX (load 42)"); // load route
    expect(options.html).toContain("$2,500.50");
    expect(options.html).toContain("Invoice total");
    expect(options.attachments).toHaveLength(1);
    expect(options.attachments[0].filename).toBe("INV-202607-0001.pdf");
    expect(options.attachments[0].content).toBe(PDF); // same buffer, not re-encoded here
  });

  it("returns the identity from the exact read used to render and send", async () => {
    await expect(sendInvoiceEmailWithIdentity("org1", "load1")).resolves.toEqual({
      sent: true,
      invoiceNumber: "INV-202607-0001",
      attempted: true,
    });
  });

  it("marks preflight skips as NOT attempted (definitive — claim-release safe)", async () => {
    readInvoiceForLoad.mockResolvedValue(okRead({ recipientEmail: null }));
    await expect(sendInvoiceEmailWithIdentity("org1", "load1")).resolves.toMatchObject({
      sent: false,
      attempted: false,
    });
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it("marks a transport failure as attempted (ambiguous — must stay claimed)", async () => {
    sendEmail.mockResolvedValue({ ok: false, attempted: true, ambiguous: true });
    await expect(sendInvoiceEmailWithIdentity("org1", "load1")).resolves.toMatchObject({
      sent: false,
      attempted: true,
    });
  });

  it("marks a transport THROW as attempted (ambiguous) but a renderer throw as not attempted", async () => {
    sendEmail.mockRejectedValueOnce(new Error("smtp down"));
    await expect(sendInvoiceEmailWithIdentity("org1", "load1")).resolves.toMatchObject({
      sent: false,
      attempted: true,
    });
    renderInvoicePdf.mockRejectedValueOnce(new Error("render crash"));
    await expect(sendInvoiceEmailWithIdentity("org1", "load1")).resolves.toMatchObject({
      sent: false,
      attempted: false,
    });
  });

  it("preserves a company suppression result as not attempted, allowing claim release", async () => {
    sendEmail.mockResolvedValue({ ok: false, messageId: null, attempted: false, ambiguous: false });
    await expect(sendInvoiceEmailWithIdentity("org1", "load1")).resolves.toMatchObject({ sent: false, attempted: false });
  });

  it("skips (returns false, no send) when the org opted out of invoice auto-email", async () => {
    invoiceEmailEnabled.mockResolvedValue(false);
    const ok = await sendInvoiceEmail("org1", "load1");
    expect(ok).toBe(false);
    expect(readInvoiceForLoad).not.toHaveBeenCalled(); // short-circuits before the read
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it("skips when the broker has no email on file (nothing to send to)", async () => {
    readInvoiceForLoad.mockResolvedValue(okRead({ recipientEmail: null }));
    const ok = await sendInvoiceEmail("org1", "load1");
    expect(ok).toBe(false);
    expect(renderInvoicePdf).not.toHaveBeenCalled();
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it("skips a whitespace-only email (treated as no email)", async () => {
    readInvoiceForLoad.mockResolvedValue(okRead({ recipientEmail: "   " }));
    const ok = await sendInvoiceEmail("org1", "load1");
    expect(ok).toBe(false);
    expect(sendEmail).not.toHaveBeenCalled();
  });

  // ── THE SECURITY GATE (defect class C-2) — dedicated test ──
  it("SECURITY GATE: NEVER auto-sends to an OCR-seeded (emailSource='parsed') unverified email", async () => {
    readInvoiceForLoad.mockResolvedValue(
      okRead({ recipientEmail: "attacker@evil.example", recipientSource: "parsed" })
    );
    const ok = await sendInvoiceEmail("org1", "load1");
    expect(ok).toBe(false);
    // The gate is enforced BEFORE any render or send — no PDF built, no email out.
    expect(renderInvoicePdf).not.toHaveBeenCalled();
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it("DOES send to a null-provenance email (legacy hand-entered rows are trusted)", async () => {
    readInvoiceForLoad.mockResolvedValue(
      okRead({ recipientEmail: "legacy@broker.example", recipientSource: null })
    );
    const ok = await sendInvoiceEmail("org1", "load1");
    expect(ok).toBe(true);
    expect(sendEmail).toHaveBeenCalledTimes(1);
  });

  it("skips when the load has no billed invoice (read returns not_found / not_billed)", async () => {
    readInvoiceForLoad.mockResolvedValue({ status: "not_billed" });
    const ok = await sendInvoiceEmail("org1", "load1");
    expect(ok).toBe(false);
    expect(sendEmail).not.toHaveBeenCalled();

    readInvoiceForLoad.mockResolvedValue({ status: "not_found" });
    expect(await sendInvoiceEmail("org1", "load1")).toBe(false);
  });

  it("propagates sendEmail's own false (a mail outage) as a false return, still no throw", async () => {
    sendEmail.mockResolvedValue({ ok: false, messageId: null });
    const ok = await sendInvoiceEmail("org1", "load1");
    expect(ok).toBe(false);
    expect(sendEmail).toHaveBeenCalledTimes(1);
  });

  it("NEVER throws: an unexpected failure inside (e.g. the read rejects) returns false and captures", async () => {
    readInvoiceForLoad.mockRejectedValue(new Error("withOrg rejected under rls_app"));
    const ok = await sendInvoiceEmail("org1", "load1");
    expect(ok).toBe(false); // did not propagate
    expect(captureError).toHaveBeenCalledTimes(1);
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it("NEVER throws: a renderer crash is caught, returns false, captures", async () => {
    renderInvoicePdf.mockRejectedValue(new Error("react-pdf blew up"));
    const ok = await sendInvoiceEmail("org1", "load1");
    expect(ok).toBe(false);
    expect(captureError).toHaveBeenCalledTimes(1);
    expect(sendEmail).not.toHaveBeenCalled();
  });
});

describe("readInvoiceEmailPreview", () => {
  beforeEach(() => {
    readInvoiceForLoad.mockReset();
    invoiceEmailEnabled.mockReset();
    renderInvoicePdf.mockReset();
    sendEmail.mockReset();
    invoiceEmailEnabled.mockResolvedValue(true);
    readInvoiceForLoad.mockResolvedValue(okRead());
  });

  it("returns the EXACT recipient/subject/body/attachment the sender would use — and sends nothing", async () => {
    const preview = await readInvoiceEmailPreview("org1", "load1");
    expect(preview).toEqual({
      status: "ok",
      to: "ap@brokerfreight.example",
      subject: "Invoice INV-202607-0001 from Acme Logistics LLC",
      body:
        "Acme Logistics LLC sent you invoice INV-202607-0001. The PDF is attached.\n\n" +
        "Invoice total: $2,500.50\n" +
        "Due date: 2026-07-31\n" +
        "Load: Chicago, IL → Dallas, TX (load 42)\n\n" +
        "Review the attached invoice for a breakdown of charges. For questions or payment instructions, contact the company listed on the invoice.\n\n" +
        "If you’ve already paid, keep this invoice for your records.",
      invoiceNumber: "INV-202607-0001",
      attachmentName: "INV-202607-0001.pdf",
      html: expect.stringContaining("Invoice total"),
    });
    expect(sendEmail).not.toHaveBeenCalled();
    expect(renderInvoicePdf).not.toHaveBeenCalled();
    renderInvoicePdf.mockResolvedValue(PDF);
    sendEmail.mockResolvedValue({ ok: true, messageId: "email-preview-match" });
    expect(await sendInvoiceEmail("org1", "load1")).toBe(true);
    if (preview.status !== "ok") throw new Error("Expected a sendable invoice preview");
    expect(sendEmail.mock.calls[0][3].html).toBe(preview.html);
  });

  it("mirrors the sender's gates in the same order", async () => {
    invoiceEmailEnabled.mockResolvedValue(false);
    await expect(readInvoiceEmailPreview("org1", "load1")).resolves.toEqual({ status: "opted_out" });

    invoiceEmailEnabled.mockResolvedValue(true);
    readInvoiceForLoad.mockResolvedValue({ status: "not_found" });
    await expect(readInvoiceEmailPreview("org1", "load1")).resolves.toEqual({ status: "not_found" });

    readInvoiceForLoad.mockResolvedValue({ status: "not_billed" });
    await expect(readInvoiceEmailPreview("org1", "load1")).resolves.toEqual({ status: "not_billed" });

    readInvoiceForLoad.mockResolvedValue(okRead({ recipientEmail: "   " }));
    await expect(readInvoiceEmailPreview("org1", "load1")).resolves.toEqual({ status: "no_email" });

    readInvoiceForLoad.mockResolvedValue(okRead({ recipientSource: "parsed" }));
    await expect(readInvoiceEmailPreview("org1", "load1")).resolves.toEqual({ status: "unverified_email" });
  });
});
