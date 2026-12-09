import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const session = { orgId: "org1", role: "admin", email: "admin@example.com", userId: "u1" };
const mocks = vi.hoisted(() => ({
  requireOrgSession: vi.fn(),
  requireRole: vi.fn(),
  readInvoiceForLoad: vi.fn(),
  sendInvoiceEmailWithIdentity: vi.fn(),
  claimInvoiceResend: vi.fn(),
  releaseInvoiceResendClaim: vi.fn(),
  readInvoiceDeliveryIndex: vi.fn(),
  recordInvoiceDeliverySuccess: vi.fn(),
  captureError: vi.fn(),
}));

vi.mock("@/lib/require-auth", () => ({ requireOrgSession: () => mocks.requireOrgSession() }));
vi.mock("@/lib/require-role", () => ({ requireRole: (roles: string[]) => mocks.requireRole(roles) }));
vi.mock("@/lib/invoice-read", () => ({ readInvoiceForLoad: (...args: unknown[]) => mocks.readInvoiceForLoad(...args) }));
vi.mock("@/lib/invoice-email", () => ({
  sendInvoiceEmailWithIdentity: (...args: unknown[]) => mocks.sendInvoiceEmailWithIdentity(...args),
}));
vi.mock("@/lib/invoice-resend", () => ({
  claimInvoiceResend: (...args: unknown[]) => mocks.claimInvoiceResend(...args),
  releaseInvoiceResendClaim: (...args: unknown[]) => mocks.releaseInvoiceResendClaim(...args),
  readInvoiceDeliveryIndex: (...args: unknown[]) => mocks.readInvoiceDeliveryIndex(...args),
  recordInvoiceDeliverySuccess: (...args: unknown[]) => mocks.recordInvoiceDeliverySuccess(...args),
}));
vi.mock("@/lib/observe", () => ({ captureError: (...args: unknown[]) => mocks.captureError(...args) }));

import { GET, POST } from "./route";

const REQUEST_ID = "123e4567-e89b-42d3-a456-426614174000";
const okRead = (over: Record<string, unknown> = {}) => ({
  status: "ok",
  recipientEmail: "ap@broker.example",
  recipientSource: "manual",
  invoiceNumber: "INV-42",
  vm: {},
  ...over,
});
function post(body: unknown = { loadId: "load1", requestId: REQUEST_ID }) {
  return new NextRequest("http://x/api/invoices/resend", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireOrgSession.mockResolvedValue(session);
  mocks.requireRole.mockResolvedValue(session);
  mocks.readInvoiceForLoad.mockResolvedValue(okRead());
  mocks.sendInvoiceEmailWithIdentity.mockResolvedValue({ sent: true, invoiceNumber: "INV-42", attempted: true });
  mocks.claimInvoiceResend.mockResolvedValue(true);
  mocks.releaseInvoiceResendClaim.mockResolvedValue(undefined);
  mocks.readInvoiceDeliveryIndex.mockResolvedValue([]);
  mocks.recordInvoiceDeliverySuccess.mockResolvedValue(true);
});

describe("GET /api/invoices/resend", () => {
  it("returns the org-scoped success ledger index to an authenticated member", async () => {
    mocks.readInvoiceDeliveryIndex.mockResolvedValue([{ loadId: "load1", sentAt: "2026-07-15T00:00:00.000Z" }]);
    const response = await GET();
    expect(response.status).toBe(200);
    expect(mocks.readInvoiceDeliveryIndex).toHaveBeenCalledWith("org1");
    await expect(response.json()).resolves.toHaveLength(1);
  });
});

describe("POST /api/invoices/resend", () => {
  it("requires the original admin/accountant send role", async () => {
    mocks.requireRole.mockResolvedValue(NextResponse.json({ error: "Forbidden" }, { status: 403 }));
    const response = await POST(post());
    expect(response.status).toBe(403);
    expect(mocks.requireRole).toHaveBeenCalledWith(["admin", "accountant"]);
    expect(mocks.readInvoiceForLoad).not.toHaveBeenCalled();
  });

  it("rejects malformed input before invoice work", async () => {
    const response = await POST(post({ loadId: "", requestId: "not-a-uuid" }));
    expect(response.status).toBe(400);
    expect(mocks.readInvoiceForLoad).not.toHaveBeenCalled();
  });

  it("rejects a parsed recipient before any claim or send", async () => {
    mocks.readInvoiceForLoad.mockResolvedValue(okRead({ recipientSource: "parsed" }));
    const response = await POST(post());
    expect(response.status).toBe(422);
    await expect(response.json()).resolves.toMatchObject({ error: expect.stringMatching(/Contact Book/) });
    expect(mocks.claimInvoiceResend).not.toHaveBeenCalled();
    expect(mocks.sendInvoiceEmailWithIdentity).not.toHaveBeenCalled();
  });

  it("claims, awaits the unchanged send helper, then records success", async () => {
    const response = await POST(post());
    expect(response.status).toBe(200);
    expect(mocks.readInvoiceForLoad).toHaveBeenCalledWith("org1", "load1");
    expect(mocks.claimInvoiceResend).toHaveBeenCalledWith("org1", "load1", "u1", REQUEST_ID);
    expect(mocks.sendInvoiceEmailWithIdentity).toHaveBeenCalledWith("org1", "load1");
    expect(mocks.recordInvoiceDeliverySuccess).toHaveBeenCalledWith("org1", "load1", "INV-42", REQUEST_ID, session);
    await expect(response.json()).resolves.toEqual({ sent: true });
  });

  it("sends only once when the same request id is replayed", async () => {
    mocks.claimInvoiceResend.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    expect((await POST(post())).status).toBe(200);
    const replay = await POST(post());
    expect(replay.status).toBe(202);
    await expect(replay.json()).resolves.toEqual({ sent: false, duplicate: true });
    expect(mocks.sendInvoiceEmailWithIdentity).toHaveBeenCalledTimes(1);
  });

  it.each([
    [{ status: "not_found" }, 404],
    [{ status: "not_billed" }, 409],
    [okRead({ recipientEmail: null }), 422],
  ] as const)("preflights lifecycle/address before claiming", async (read, status) => {
    mocks.readInvoiceForLoad.mockResolvedValue(read);
    const response = await POST(post());
    expect(response.status).toBe(status);
    expect(mocks.claimInvoiceResend).not.toHaveBeenCalled();
  });

  it("keeps an ambiguous failed send claimed and writes no success row", async () => {
    mocks.claimInvoiceResend.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    mocks.sendInvoiceEmailWithIdentity.mockResolvedValueOnce({ sent: false, invoiceNumber: "INV-42", attempted: true });
    expect((await POST(post())).status).toBe(422);
    expect((await POST(post())).status).toBe(202);
    expect(mocks.sendInvoiceEmailWithIdentity).toHaveBeenCalledTimes(1);
    expect(mocks.releaseInvoiceResendClaim).not.toHaveBeenCalled();
    expect(mocks.recordInvoiceDeliverySuccess).not.toHaveBeenCalled();
  });

  it("releases the claim after a definitive (unattempted) helper failure so the request id can retry", async () => {
    mocks.claimInvoiceResend.mockResolvedValue(true);
    mocks.sendInvoiceEmailWithIdentity.mockResolvedValue({ sent: false, invoiceNumber: null, attempted: false });
    expect((await POST(post())).status).toBe(422);
    expect(mocks.releaseInvoiceResendClaim).toHaveBeenCalledWith("org1", "load1", "u1", REQUEST_ID);
    // The released claim means the SAME requestId is claimable again on retry.
    expect((await POST(post())).status).toBe(422);
    expect(mocks.sendInvoiceEmailWithIdentity).toHaveBeenCalledTimes(2);
    expect(mocks.recordInvoiceDeliverySuccess).not.toHaveBeenCalled();
  });

  it("records the invoice identity actually rendered when it changed after preflight", async () => {
    mocks.readInvoiceForLoad.mockResolvedValue(okRead({ invoiceNumber: "INV-A" }));
    mocks.sendInvoiceEmailWithIdentity.mockResolvedValue({ sent: true, invoiceNumber: "INV-B" });
    const response = await POST(post());
    expect(response.status).toBe(200);
    expect(mocks.recordInvoiceDeliverySuccess).toHaveBeenCalledWith(
      "org1", "load1", "INV-B", REQUEST_ID, session
    );
  });
});
