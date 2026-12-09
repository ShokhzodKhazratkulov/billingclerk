import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";
import { PostPaymentError } from "@/lib/payments/payment-errors";

const session = { orgId: "org1", role: "accountant", email: "acct@example.com", userId: "u1" };
const mocks = vi.hoisted(() => ({
  requireRole: vi.fn(),
  findLoad: vi.fn(),
  updateFinancials: vi.fn(),
  logAction: vi.fn(),
  recordInvoiceDeliveryReset: vi.fn(),
  captureError: vi.fn(),
  lockFinancials: vi.fn(),
}));
const tx = {
  load: { findFirst: mocks.findLoad },
  financials: { updateMany: mocks.updateFinancials },
};

vi.mock("@/lib/require-role", () => ({ requireRole: (roles: string[]) => mocks.requireRole(roles) }));
vi.mock("@/lib/with-org", () => ({
  withOrg: (orgId: string, fn: (value: unknown) => unknown) => {
    expect(orgId).toBe("org1");
    return fn(tx);
  },
}));
vi.mock("@/lib/audit-critical", () => ({ logActionCritical: (...args: unknown[]) => mocks.logAction(...args) }));
vi.mock("@/lib/invoice-resend", () => ({
  recordInvoiceDeliveryReset: (...args: unknown[]) => mocks.recordInvoiceDeliveryReset(...args),
}));
vi.mock("@/lib/observe", () => ({ captureError: (...args: unknown[]) => mocks.captureError(...args) }));
vi.mock("@/lib/payments/payment-post-support", () => ({
  lockFinancialsTx: (...args: unknown[]) => mocks.lockFinancials(...args),
}));
vi.mock("@/lib/invoice-void", () => ({
  voidInvoiceTx: async (
    value: typeof tx,
    orgId: string,
    args: { loadId: string },
  ) => {
    const load = await mocks.findLoad({
      where: { id: args.loadId, orgId },
      select: expect.anything(),
    });
    if (!load?.financials) return { kind: "not_found" as const };
    await mocks.lockFinancials(value, orgId, load.financials.id, true);
    const current = await mocks.findLoad({
      where: { id: args.loadId, orgId },
      select: expect.anything(),
    });
    if (!current?.financials) return { kind: "not_found" as const };
    const priorStatus = current.financials.invoiceStatus;
    const priorInvoiceNumber = current.financials.invoiceNumber;
    if (!["Invoiced", "Sent", "Overdue"].includes(priorStatus)) {
      return { kind: "invalid_status" as const, priorStatus };
    }
    const updated = await mocks.updateFinancials({
      where: { id: current.financials.id, orgId, invoiceStatus: priorStatus },
      data: { invoiceStatus: "Pending", invoiceNumber: null },
    });
    if (updated.count !== 1) return { kind: "conflict" as const };
    await mocks.recordInvoiceDeliveryReset(value, orgId, current.id);
    return {
      kind: "reverted" as const,
      loadId: current.id,
      loadNumber: current.loadNumber,
      financialsId: current.financials.id,
      priorStatus,
      priorInvoiceNumber,
      reversedPaymentCount: 0,
    };
  },
}));

import { POST } from "./route";

function post(body: unknown) {
  return new NextRequest("http://x/api/invoices/void", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body && typeof body === "object" ? { expectedInvoiceNumber: "INV-202607-0042", ...body } : body),
  });
}

function financialLoad(invoiceStatus: string) {
  return {
    id: "load1",
    loadNumber: "L-100",
    financials: { id: "fin1", invoiceStatus, invoiceNumber: "INV-202607-0042" },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireRole.mockResolvedValue(session);
  mocks.findLoad.mockResolvedValue(financialLoad("Sent"));
  mocks.updateFinancials.mockResolvedValue({ count: 1 });
  mocks.logAction.mockResolvedValue(undefined);
  mocks.recordInvoiceDeliveryReset.mockResolvedValue(undefined);
  mocks.lockFinancials.mockResolvedValue({ id: "fin1" });
});

describe("POST /api/invoices/void", () => {
  it("denies roles outside admin/accountant before parsing or querying", async () => {
    mocks.requireRole.mockResolvedValue(NextResponse.json({ error: "Forbidden" }, { status: 403 }));
    const response = await POST(post({ loadId: "load1", reason: "Duplicate invoice" }));
    expect(response.status).toBe(403);
    expect(mocks.requireRole).toHaveBeenCalledWith(["admin", "accountant"]);
    expect(mocks.findLoad).not.toHaveBeenCalled();
  });

  it.each([undefined, "", "x".repeat(301)])("rejects missing or out-of-bounds reason %s", async (reason) => {
    const response = await POST(post({ loadId: "load1", ...(reason === undefined ? {} : { reason }) }));
    expect(response.status).toBe(400);
    expect(mocks.findLoad).not.toHaveBeenCalled();
  });

  it.each(["Invoiced", "Sent", "Overdue"])("reverts %s and clears only the invoice number", async (status) => {
    mocks.findLoad.mockResolvedValue(financialLoad(status));
    const response = await POST(post({ loadId: "load1", reason: "  Reissue with correction  " }));
    expect(response.status).toBe(200);
    expect(mocks.findLoad).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: "load1", orgId: "org1" },
    }));
    expect(mocks.updateFinancials).toHaveBeenCalledWith({
      where: { id: "fin1", orgId: "org1", invoiceStatus: status },
      data: { invoiceStatus: "Pending", invoiceNumber: null },
    });
    expect(mocks.logAction).toHaveBeenCalledWith(session, expect.objectContaining({
      action: "invoice.void",
      entityType: "Load",
      entityId: "load1",
      changes: {
        reason: "Reissue with correction",
        reversedPaymentCount: 0,
        before: { invoiceStatus: status, invoiceNumber: "INV-202607-0042" },
        after: { invoiceStatus: "Pending", invoiceNumber: null },
      },
    }), tx);
    expect(mocks.recordInvoiceDeliveryReset).toHaveBeenCalledWith(tx, "org1", "load1");
  });

  it.each(["Pending", "Paid"])("refuses %s without writing or auditing", async (status) => {
    mocks.findLoad.mockResolvedValue(financialLoad(status));
    const response = await POST(post({ loadId: "load1", reason: "Try revert" }));
    expect(response.status).toBe(409);
    expect(mocks.updateFinancials).not.toHaveBeenCalled();
    expect(mocks.logAction).not.toHaveBeenCalled();
  });

  it("hides a missing or cross-org load as 404", async () => {
    mocks.findLoad.mockResolvedValue(null);
    const response = await POST(post({ loadId: "other-org-load", reason: "Wrong invoice" }));
    expect(response.status).toBe(404);
    expect(mocks.findLoad).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: "other-org-load", orgId: "org1" },
    }));
    expect(mocks.updateFinancials).not.toHaveBeenCalled();
  });

  it("returns 409 and skips audit when the compare-and-set loses a race", async () => {
    mocks.updateFinancials.mockResolvedValue({ count: 0 });
    const response = await POST(post({ loadId: "load1", reason: "Duplicate invoice" }));
    expect(response.status).toBe(409);
    expect(mocks.logAction).not.toHaveBeenCalled();
    expect(mocks.recordInvoiceDeliveryReset).not.toHaveBeenCalled();
  });

  it("fails the transaction path when the functional delivery reset cannot be recorded", async () => {
    mocks.recordInvoiceDeliveryReset.mockRejectedValue(new Error("reset unavailable"));
    const response = await POST(post({ loadId: "load1", reason: "Duplicate invoice" }));
    expect(response.status).toBe(500);
    expect(mocks.logAction).not.toHaveBeenCalled();
  });

  it("does not return success until the in-transaction audit has completed", async () => {
    let finishAudit!: () => void;
    mocks.logAction.mockReturnValue(new Promise<void>((resolve) => { finishAudit = resolve; }));
    let settled = false;
    const responsePromise = POST(post({ loadId: "load1", reason: "Duplicate invoice" }))
      .finally(() => { settled = true; });
    await vi.waitFor(() => expect(mocks.logAction).toHaveBeenCalledOnce());
    await Promise.resolve();
    expect(settled).toBe(false);
    finishAudit();
    expect((await responsePromise).status).toBe(200);
  });

  it("captures unexpected failures", async () => {
    mocks.findLoad.mockRejectedValue(new Error("database unavailable"));
    const response = await POST(post({ loadId: "load1", reason: "Duplicate invoice" }));
    expect(response.status).toBe(500);
    expect(mocks.captureError).toHaveBeenCalledWith(expect.any(Error), {
      scope: "api.invoices.void.POST",
      extra: { orgId: "org1" },
    });
  });

  it("surfaces the disabled canonical-writer gate as a retryable 503", async () => {
    mocks.findLoad.mockRejectedValue(new PostPaymentError(
      "cutover_pending",
      "Payment posting is briefly paused for ledger cutover",
    ));
    const response = await POST(post({ loadId: "load1", reason: "Duplicate invoice" }));
    expect(response.status).toBe(503);
    expect(response.headers.get("Retry-After")).toBe("30");
    await expect(response.json()).resolves.toMatchObject({ reason: "cutover_pending" });
    expect(mocks.captureError).not.toHaveBeenCalled();
    expect(mocks.logAction).not.toHaveBeenCalled();
  });
});
