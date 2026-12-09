import { beforeEach, describe, expect, it, vi } from "vitest";

const { session, requireRole, withOrg, createRemittanceBatchTx, logActionCritical } = vi.hoisted(() => {
  const session = { orgId: "org-1", role: "accountant", email: "a@example.com", userId: "user-1" };
  return {
    session,
    requireRole: vi.fn(async () => session),
    withOrg: vi.fn(async (_orgId: string, fn: (tx: unknown) => Promise<unknown>) => fn({})),
    createRemittanceBatchTx: vi.fn(),
    logActionCritical: vi.fn(),
  };
});

vi.mock("@/lib/require-role", () => ({ requireRole }));
vi.mock("@/lib/with-org", () => ({ withOrg }));
vi.mock("@/lib/payments/remittance-batch", () => ({ createRemittanceBatchTx }));
vi.mock("@/lib/audit-critical", () => ({ logActionCritical }));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));

import { NextRequest, NextResponse } from "next/server";
import { POST } from "./route";

const post = (body: unknown) => new NextRequest("http://local/api/payments/batches", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});
const forbidden = () => NextResponse.json({ error: "Forbidden" }, { status: 403 }) as never;

beforeEach(() => {
  vi.clearAllMocks();
  requireRole.mockResolvedValue(session);
  withOrg.mockImplementation(async (_orgId: string, fn: (tx: unknown) => Promise<unknown>) => fn({}));
});

describe("POST /api/payments/batches", () => {
  const body = {
    requestId: "batch-request-1",
    payerLabel: "ACME Broker",
    receivedDate: "2026-08-31",
    statedTotal: "$2,500.00",
    method: "check",
  };

  it("creates with integer cents and a critical audit", async () => {
    createRemittanceBatchTx.mockResolvedValue({
      deduplicated: false,
      batch: {
        id: "batch-1",
        statedTotalCents: 250_000,
        method: "check",
        receivedDate: new Date("2026-08-31T00:00:00.000Z"),
      },
    });
    expect((await POST(post(body))).status).toBe(201);
    expect(createRemittanceBatchTx).toHaveBeenCalledWith(expect.anything(), "org-1", expect.objectContaining({
      statedTotalCents: 250_000,
    }));
    expect(logActionCritical).toHaveBeenCalledTimes(1);
  });

  it("returns an exact replay without duplicating the critical create audit", async () => {
    createRemittanceBatchTx.mockResolvedValue({
      deduplicated: true,
      batch: {
        id: "batch-1",
        statedTotalCents: 250_000,
        method: "check",
        receivedDate: new Date("2026-08-31T00:00:00.000Z"),
      },
    });
    const response = await POST(post(body));
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({ deduplicated: true });
    expect(logActionCritical).not.toHaveBeenCalled();
  });

  it("rejects bad money and unauthorized roles before writing", async () => {
    expect((await POST(post({ ...body, statedTotal: "2500,00" }))).status).toBe(400);
    expect(createRemittanceBatchTx).not.toHaveBeenCalled();
    requireRole.mockResolvedValue(forbidden());
    expect((await POST(post(body))).status).toBe(403);
  });
});
