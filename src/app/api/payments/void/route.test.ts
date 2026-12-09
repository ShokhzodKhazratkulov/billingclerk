import { beforeEach, describe, expect, it, vi } from "vitest";

const { session, requireRole, withOrg, postReversal, logActionCritical, findFirst } = vi.hoisted(() => {
  const session = { orgId: "org-1", role: "admin", email: "a@example.com", userId: "user-1" };
  return {
    session,
    requireRole: vi.fn(async () => session),
    withOrg: vi.fn(),
    postReversal: vi.fn(),
    logActionCritical: vi.fn(),
    findFirst: vi.fn(),
  };
});

vi.mock("@/lib/require-role", () => ({ requireRole }));
vi.mock("@/lib/with-org", () => ({ withOrg }));
vi.mock("@/lib/payments/post-payment", () => ({ postReversal }));
vi.mock("@/lib/audit-critical", () => ({ logActionCritical }));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));

import { NextRequest, NextResponse } from "next/server";
import { POST } from "./route";

const request = (body: unknown) => new NextRequest("http://local/api/payments/void", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});
const forbidden = () => NextResponse.json({ error: "Forbidden" }, { status: 403 }) as never;

beforeEach(() => {
  vi.clearAllMocks();
  requireRole.mockResolvedValue(session);
  withOrg.mockImplementation(async (_orgId: string, fn: (tx: unknown) => Promise<unknown>) =>
    fn({ invoicePayment: { findFirst } }),
  );
  findFirst.mockResolvedValue({ method: "ach" });
  postReversal.mockResolvedValue({ reversal: { id: "rev-1" }, recompute: {}, deduplicated: false });
});

describe("POST /api/payments/void", () => {
  const body = { financialsId: "fin-1", paymentId: "pay-1", reason: "duplicate" };

  it("derives method and actor from trusted state, reverses, and critical-audits", async () => {
    expect((await POST(request(body))).status).toBe(201);
    expect(postReversal).toHaveBeenCalledWith(expect.anything(), "org-1", expect.objectContaining({
      method: "ach",
      actorKind: "user",
      postedByUserId: "user-1",
      postedByEmail: "a@example.com",
    }));
    expect(logActionCritical).toHaveBeenCalledTimes(1);
  });

  it("requires a non-empty reason and refuses roles before reads", async () => {
    expect((await POST(request({ ...body, reason: " " }))).status).toBe(400);
    expect(postReversal).not.toHaveBeenCalled();
    requireRole.mockResolvedValue(forbidden());
    expect((await POST(request(body))).status).toBe(403);
    expect(findFirst).not.toHaveBeenCalled();
  });

  it("404s a tenant-scoped missing payment", async () => {
    findFirst.mockResolvedValue(null);
    expect((await POST(request(body))).status).toBe(404);
    expect(postReversal).not.toHaveBeenCalled();
  });
});
