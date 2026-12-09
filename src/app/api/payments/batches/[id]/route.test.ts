import { beforeEach, describe, expect, it, vi } from "vitest";

const { session, requireRole, withOrg, readRemittanceBatchTx } = vi.hoisted(() => {
  const session = { orgId: "org-1", role: "accountant", email: "a@example.com", userId: "user-1" };
  return {
    session,
    requireRole: vi.fn(async () => session),
    withOrg: vi.fn(async (_orgId: string, fn: (tx: unknown) => Promise<unknown>) => fn({})),
    readRemittanceBatchTx: vi.fn(),
  };
});

vi.mock("@/lib/require-role", () => ({ requireRole }));
vi.mock("@/lib/with-org", () => ({ withOrg }));
vi.mock("@/lib/payments/payment-read", () => ({ readRemittanceBatchTx }));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));

import { NextRequest, NextResponse } from "next/server";
import { GET } from "./route";

const forbidden = () => NextResponse.json({ error: "Forbidden" }, { status: 403 }) as never;

beforeEach(() => {
  vi.clearAllMocks();
  requireRole.mockResolvedValue(session);
  withOrg.mockImplementation(async (_orgId: string, fn: (tx: unknown) => Promise<unknown>) => fn({}));
});

describe("GET /api/payments/batches/[id]", () => {
  it("reads the batch through the tenant-scoped service", async () => {
    readRemittanceBatchTx.mockResolvedValue({ id: "batch-1", payments: [] });
    const response = await GET(
      new NextRequest("http://local/api/payments/batches/batch-1"),
      { params: Promise.resolve({ id: "batch-1" }) },
    );
    expect(response.status).toBe(200);
    expect(readRemittanceBatchTx).toHaveBeenCalledWith(expect.anything(), "org-1", "batch-1");
  });

  it("refuses unauthorized roles before the reader", async () => {
    requireRole.mockResolvedValue(forbidden());
    const response = await GET(
      new NextRequest("http://local/api/payments/batches/batch-1"),
      { params: Promise.resolve({ id: "batch-1" }) },
    );
    expect(response.status).toBe(403);
    expect(readRemittanceBatchTx).not.toHaveBeenCalled();
  });
});
