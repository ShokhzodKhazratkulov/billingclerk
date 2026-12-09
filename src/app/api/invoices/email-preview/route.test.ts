import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const session = { orgId: "org1", role: "admin", email: "admin@example.com", userId: "u1" };
const mocks = vi.hoisted(() => ({
  requireRole: vi.fn(),
  readInvoiceEmailPreview: vi.fn(),
  captureError: vi.fn(),
}));

vi.mock("@/lib/require-role", () => ({ requireRole: (roles: string[]) => mocks.requireRole(roles) }));
vi.mock("@/lib/invoice-email", () => ({
  readInvoiceEmailPreview: (...args: unknown[]) => mocks.readInvoiceEmailPreview(...args),
}));
vi.mock("@/lib/observe", () => ({ captureError: (...args: unknown[]) => mocks.captureError(...args) }));

import { GET } from "./route";

const OK_PREVIEW = {
  status: "ok" as const,
  to: "ap@broker.example",
  subject: "Invoice INV-42 from Acme",
  body: "Please find attached invoice INV-42 from Acme.",
  html: "<h1>Invoice INV-42 from Acme</h1>",
  invoiceNumber: "INV-42",
  attachmentName: "INV-42.pdf",
};

function get(loadId?: string) {
  const qs = loadId === undefined ? "" : `?loadId=${encodeURIComponent(loadId)}`;
  return new NextRequest(`http://x/api/invoices/email-preview${qs}`);
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireRole.mockResolvedValue(session);
  mocks.readInvoiceEmailPreview.mockResolvedValue(OK_PREVIEW);
});

describe("GET /api/invoices/email-preview", () => {
  it("requires the same admin/accountant role as the send", async () => {
    mocks.requireRole.mockResolvedValue(NextResponse.json({ error: "Forbidden" }, { status: 403 }));
    const response = await GET(get("load1"));
    expect(response.status).toBe(403);
    expect(mocks.requireRole).toHaveBeenCalledWith(["admin", "accountant"]);
    expect(mocks.readInvoiceEmailPreview).not.toHaveBeenCalled();
  });

  it("rejects a missing loadId before any read", async () => {
    const response = await GET(get());
    expect(response.status).toBe(400);
    expect(mocks.readInvoiceEmailPreview).not.toHaveBeenCalled();
  });

  it("returns the exact preview payload for a sendable invoice — no send, no claim", async () => {
    const response = await GET(get("load1"));
    expect(response.status).toBe(200);
    expect(mocks.readInvoiceEmailPreview).toHaveBeenCalledWith("org1", "load1");
    await expect(response.json()).resolves.toEqual({
      to: "ap@broker.example",
      subject: "Invoice INV-42 from Acme",
      body: "Please find attached invoice INV-42 from Acme.",
      html: "<h1>Invoice INV-42 from Acme</h1>",
      invoiceNumber: "INV-42",
      attachmentName: "INV-42.pdf",
    });
  });

  it.each([
    ["not_found", 404],
    ["not_billed", 409],
    ["unverified_email", 422],
    ["no_email", 422],
    ["opted_out", 422],
  ] as const)("maps a %s preview to %d with the send-preflight message", async (status, code) => {
    mocks.readInvoiceEmailPreview.mockResolvedValue({ status });
    const response = await GET(get("load1"));
    expect(response.status).toBe(code);
    const body = await response.json();
    expect(typeof body.error).toBe("string");
    expect(body.error.length).toBeGreaterThan(0);
  });

  it("captures and 500s on an unexpected failure without leaking details", async () => {
    mocks.readInvoiceEmailPreview.mockRejectedValue(new Error("db down"));
    const response = await GET(get("load1"));
    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toEqual({ error: "Failed to build the email preview" });
    expect(mocks.captureError).toHaveBeenCalledTimes(1);
  });
});
