import { beforeEach, describe, expect, it, vi } from "vitest";

const { session, requireRole, withOrg, postPayment, readInvoicePaymentsTx, logActionCritical } = vi.hoisted(() => {
  const session = { orgId: "org-1", role: "accountant", email: "a@example.com", userId: "user-1" };
  return {
    session,
    requireRole: vi.fn(async () => session),
    withOrg: vi.fn(async (_orgId: string, fn: (tx: unknown) => Promise<unknown>) => fn({})),
    postPayment: vi.fn(),
    readInvoicePaymentsTx: vi.fn(),
    logActionCritical: vi.fn(),
  };
});

vi.mock("@/lib/require-role", () => ({ requireRole }));
vi.mock("@/lib/with-org", () => ({ withOrg }));
vi.mock("@/lib/payments/post-payment", () => ({ postPayment }));
vi.mock("@/lib/payments/payment-read", () => ({ readInvoicePaymentsTx }));
vi.mock("@/lib/audit-critical", () => ({ logActionCritical }));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));

import { NextRequest, NextResponse } from "next/server";
import { GET, POST } from "./route";

const forbidden = () => NextResponse.json({ error: "Forbidden" }, { status: 403 }) as never;
const get = (query = "") => new NextRequest(`http://local/api/payments${query}`);
const post = (body: unknown) => new NextRequest("http://local/api/payments", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

beforeEach(() => {
  vi.clearAllMocks();
  requireRole.mockResolvedValue(session);
  withOrg.mockImplementation(async (_orgId: string, fn: (tx: unknown) => Promise<unknown>) => fn({}));
});

describe("GET /api/payments", () => {
  it("requires an authorized money role and scopes the read", async () => {
    readInvoicePaymentsTx.mockResolvedValue({ financials: { id: "fin-1" }, payments: [] });
    expect((await GET(get("?financialsId=fin-1"))).status).toBe(200);
    expect(requireRole).toHaveBeenCalledWith(["admin", "accountant"]);
    expect(readInvoicePaymentsTx).toHaveBeenCalledWith(expect.anything(), "org-1", "fin-1");
  });

  it("refuses viewer/driver before tenant reads and rejects a missing id", async () => {
    requireRole.mockResolvedValue(forbidden());
    expect((await GET(get("?financialsId=fin-1"))).status).toBe(403);
    expect(readInvoicePaymentsTx).not.toHaveBeenCalled();
    requireRole.mockResolvedValue(session);
    expect((await GET(get())).status).toBe(400);
  });
});

describe("POST /api/payments", () => {
  const body = {
    requestId: "payment-route-request-1",
    financialsId: "fin-1",
    amount: "$1,500.25",
    fee: "25.00",
    direction: "receipt",
    method: "ach",
    referenceNumber: "ACH-9",
    receivedDate: "2026-08-31",
  };

  it("converts dollars once, derives actor identity, and critical-audits the post", async () => {
    postPayment.mockResolvedValue({
      payment: { id: "pay-1", financialsId: "fin-1", orgId: "org-1" },
      recompute: {},
      deduplicated: false,
    });
    const response = await POST(post(body));
    expect(response.status).toBe(201);
    expect(postPayment).toHaveBeenCalledWith(expect.anything(), "org-1", expect.objectContaining({
      requestId: "payment-route-request-1",
      amountCents: 150_025,
      feeCents: 2_500,
      actorKind: "user",
      postedByUserId: "user-1",
      postedByEmail: "a@example.com",
    }));
    expect(logActionCritical).toHaveBeenCalledTimes(1);
  });

  it("returns 200 for replay without duplicating the audit", async () => {
    postPayment.mockResolvedValue({ payment: { id: "pay-1" }, recompute: {}, deduplicated: true });
    expect((await POST(post(body))).status).toBe(200);
    expect(logActionCritical).not.toHaveBeenCalled();
  });

  it("rejects malformed/locale-comma/actor-injected input before the writer", async () => {
    for (const bad of [
      { ...body, amount: "500,00" },
      { ...body, amount: "" },
      { ...body, actorKind: "backfill" },
    ]) {
      expect((await POST(post(bad))).status).toBe(400);
    }
    expect(postPayment).not.toHaveBeenCalled();
  });

  it("refuses unauthorized roles server-side", async () => {
    requireRole.mockResolvedValue(forbidden());
    expect((await POST(post(body))).status).toBe(403);
    expect(postPayment).not.toHaveBeenCalled();
  });
});
