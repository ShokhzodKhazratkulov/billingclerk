import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const requireRole = vi.fn();
const withOrg = vi.fn();
const logAction = vi.fn();
const captureError = vi.fn();

vi.mock("@/lib/require-role", () => ({ requireRole: (...args: unknown[]) => requireRole(...args) }));
vi.mock("@/lib/with-org", () => ({ withOrg: (...args: unknown[]) => withOrg(...args) }));
vi.mock("@/lib/audit", () => ({ logAction: (...args: unknown[]) => logAction(...args) }));
vi.mock("@/lib/observe", () => ({ captureError: (...args: unknown[]) => captureError(...args) }));

import { POST } from "./route";

const session = { orgId: "org_1", userId: "user_1", email: "ops@example.com", role: "dispatcher" };
const request = () => new NextRequest("http://test/api/loads/load_1/review", { method: "POST" });
const params = { params: Promise.resolve({ id: "load_1" }) };

function txFor(load: unknown) {
  return {
    load: {
      findFirst: vi.fn().mockResolvedValue(load),
      updateMany: vi.fn().mockResolvedValue({ count: load ? 1 : 0 }),
    },
    document: { updateMany: vi.fn().mockResolvedValue({ count: 2 }) },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  requireRole.mockResolvedValue(session);
  logAction.mockResolvedValue(undefined);
});

describe("POST /api/loads/[id]/review", () => {
  it("uses the load-write role gate", async () => {
    requireRole.mockResolvedValue(NextResponse.json({ error: "Forbidden" }, { status: 403 }));
    const response = await POST(request(), params);
    expect(response.status).toBe(403);
    expect(withOrg).not.toHaveBeenCalled();
  });

  it("clears the load and attached document flags and audits confirmed values", async () => {
    const tx = txFor({ id: "load_1", needsReview: true, vin: "VIN-123", financials: { grossRate: 125000 } });
    withOrg.mockImplementation((_orgId: string, fn: (client: unknown) => unknown) => fn(tx));

    const response = await POST(request(), params);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, cleared: true });
    expect(tx.load.updateMany).toHaveBeenCalledWith({
      where: { id: "load_1", orgId: "org_1", needsReview: true },
      data: { needsReview: false },
    });
    expect(tx.document.updateMany).toHaveBeenCalledWith({
      where: { orgId: "org_1", loadId: "load_1", needsReview: true },
      data: { needsReview: false },
    });
    expect(logAction).toHaveBeenCalledWith(
      session,
      expect.objectContaining({
        action: "load.review.confirm",
        changes: expect.objectContaining({
          after: expect.objectContaining({ confirmedVin: "VIN-123", confirmedGrossRateCents: 125000 }),
        }),
      }),
      tx
    );
  });

  it("is idempotent when the flag is already clear", async () => {
    const tx = txFor({ id: "load_1", needsReview: false, vin: null, financials: null });
    withOrg.mockImplementation((_orgId: string, fn: (client: unknown) => unknown) => fn(tx));

    const response = await POST(request(), params);
    expect(await response.json()).toEqual({ ok: true, cleared: false });
    expect(tx.load.updateMany).not.toHaveBeenCalled();
    expect(tx.document.updateMany).not.toHaveBeenCalled();
    expect(logAction).not.toHaveBeenCalled();
  });

  it("does not reveal a load outside the org", async () => {
    withOrg.mockImplementation((_orgId: string, fn: (client: unknown) => unknown) => fn(txFor(null)));
    const response = await POST(request(), params);
    expect(response.status).toBe(404);
  });
});
