import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const session = { orgId: "org1", role: "accountant", email: "acct@example.com", userId: "u1" };
const mocks = vi.hoisted(() => ({
  requireRole: vi.fn(),
  findLoad: vi.fn(),
  findCustomer: vi.fn(),
  setArFollowUpPause: vi.fn(),
  logAction: vi.fn(),
  captureError: vi.fn(),
}));
const tx = {
  load: { findFirst: mocks.findLoad },
  customer: { findFirst: mocks.findCustomer },
};

vi.mock("@/lib/require-role", () => ({ requireRole: (roles: string[]) => mocks.requireRole(roles) }));
vi.mock("@/lib/with-org", () => ({
  withOrg: (orgId: string, fn: (value: unknown) => unknown) => {
    expect(orgId).toBe("org1");
    return fn(tx);
  },
}));
// R11: the pause engine MOVED from `reply-approve.ts` (deleted with the legacy
// AR decide path) to `follow-up-pause.ts`, unchanged apart from suppressing —
// rather than expiring — the broker's leftover drafts. This route is one of its
// two remaining callers and its behaviour here is identical.
vi.mock("@/lib/ar-agent/follow-up-pause", () => ({
  setArFollowUpPause: (...args: unknown[]) => mocks.setArFollowUpPause(...args),
}));
vi.mock("@/lib/audit", () => ({ logAction: (...args: unknown[]) => mocks.logAction(...args) }));
vi.mock("@/lib/observe", () => ({ captureError: (...args: unknown[]) => mocks.captureError(...args) }));

import { POST } from "./route";

function post(body: unknown) {
  return new NextRequest("http://x/api/invoices/call", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireRole.mockResolvedValue(session);
  mocks.findLoad.mockResolvedValue({ id: "load1", customerId: "cust1" });
  mocks.findCustomer.mockResolvedValue({ id: "cust1" });
  mocks.setArFollowUpPause.mockResolvedValue({
    kind: "paused",
    followUpKind: "promise",
    pausedUntil: new Date("2026-07-22T00:00:00.000Z"),
    reasoning: "paused",
    expiredProposals: 0,
  });
  mocks.logAction.mockResolvedValue(undefined);
});

describe("POST /api/invoices/call", () => {
  it("denies roles outside admin/accountant before parsing or querying", async () => {
    mocks.requireRole.mockResolvedValue(NextResponse.json({ error: "Forbidden" }, { status: 403 }));
    const response = await POST(post({ loadId: "load1", note: "Called AP" }));
    expect(response.status).toBe(403);
    expect(mocks.requireRole).toHaveBeenCalledWith(["admin", "accountant"]);
    expect(mocks.findLoad).not.toHaveBeenCalled();
  });

  it.each(["", "x".repeat(501)])("rejects note bounds before the transaction", async (note) => {
    const response = await POST(post({ loadId: "load1", note }));
    expect(response.status).toBe(400);
    expect(mocks.findLoad).not.toHaveBeenCalled();
  });

  it("logs a no-answer call without creating an AR pause", async () => {
    const response = await POST(post({ loadId: "load1", note: "Left voicemail", outcome: "no-answer" }));
    expect(response.status).toBe(200);
    expect(mocks.setArFollowUpPause).not.toHaveBeenCalled();
    expect(mocks.logAction).toHaveBeenCalledWith(session, expect.objectContaining({
      action: "invoice.call.log",
      entityType: "Load",
      entityId: "load1",
      changes: expect.objectContaining({ note: "Left voicemail", outcome: "no-answer" }),
    }), tx);
  });

  it("reuses the shared promise writer with a null source reply and audits its result", async () => {
    const response = await POST(post({
      loadId: "load1",
      note: "AP promised Friday",
      outcome: "promise-to-pay",
      promisedDate: "2026-07-20",
    }));
    expect(response.status).toBe(200);
    expect(mocks.setArFollowUpPause).toHaveBeenCalledWith(tx, expect.objectContaining({
      orgId: "org1",
      customerId: "cust1",
      outcome: "promise-to-pay",
      promisedDate: "2026-07-20",
      decidedBy: "u1",
      sourceReplyId: null,
    }));
    expect(mocks.logAction).toHaveBeenCalledWith(session, expect.objectContaining({
      changes: expect.objectContaining({
        note: "AP promised Friday",
        followUpKind: "promise",
        pausedUntil: "2026-07-22T00:00:00.000Z",
      }),
    }), tx);
  });

  it("hides a missing/cross-org load as 404 and creates no audit or pause", async () => {
    mocks.findLoad.mockResolvedValue(null);
    const response = await POST(post({ loadId: "other-org-load", note: "Called" }));
    expect(response.status).toBe(404);
    expect(mocks.findLoad).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: "other-org-load", orgId: "org1" },
    }));
    expect(mocks.logAction).not.toHaveBeenCalled();
    expect(mocks.setArFollowUpPause).not.toHaveBeenCalled();
  });

  it("refuses a pause when the linked customer is absent from the org", async () => {
    mocks.findCustomer.mockResolvedValue(null);
    const response = await POST(post({ loadId: "load1", note: "Disputed", outcome: "dispute" }));
    expect(response.status).toBe(422);
    expect(mocks.findCustomer).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: "cust1", orgId: "org1" },
    }));
    expect(mocks.logAction).not.toHaveBeenCalled();
  });

  it("maps a shared-writer conflict to 409 so the transaction rolls back", async () => {
    mocks.setArFollowUpPause.mockResolvedValue({
      kind: "error",
      reason: "conflict",
      error: "Concurrent pause won",
    });
    const response = await POST(post({ loadId: "load1", note: "Disputed", outcome: "dispute" }));
    expect(response.status).toBe(409);
    expect(mocks.logAction).not.toHaveBeenCalled();
  });
});
