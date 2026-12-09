import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";
import { toDayStringUTC } from "@/lib/date-utils";

const requireMobileContext = vi.fn();
const readDriverExpenses = vi.fn();
const submitDriverExpense = vi.fn();
const captureError = vi.fn();

vi.mock("@/lib/mobile/context", () => ({
  requireMobileContext: (...args: unknown[]) => requireMobileContext(...args),
}));
// Capabilities are intentionally NOT mocked: `canSubmit` must reflect what the
// real role table grants, so a capability edit fails here, not in the field.
vi.mock("@/lib/mobile/expense-server", async () => {
  const actual = await vi.importActual("@/lib/mobile/expense-server");
  return {
    ...actual,
    readDriverExpenses: (...args: unknown[]) => readDriverExpenses(...args),
    submitDriverExpense: (...args: unknown[]) => submitDriverExpense(...args),
  };
});
vi.mock("@/lib/with-org", () => ({
  withOrg: (_orgId: string, fn: (tx: unknown) => unknown) => fn({}),
}));
vi.mock("@/lib/observe", () => ({
  captureError: (...args: unknown[]) => captureError(...args),
}));

import { GET, POST } from "./route";

const emptyPayload = {
  expenses: [],
  summary: {
    submittedCount: 0,
    submittedCents: 0,
    approvedCents: 0,
    truncated: false,
  },
};

const driverContext = {
  userId: "user-1",
  email: "driver@example.com",
  orgId: "org-1",
  role: "driver",
  driverId: "driver-1",
};

beforeEach(() => {
  vi.clearAllMocks();
  requireMobileContext.mockResolvedValue(driverContext);
  readDriverExpenses.mockResolvedValue(emptyPayload);
});

describe("GET /api/mobile/v1/finance/expenses", () => {
  it("short-circuits on mobile authentication failure", async () => {
    requireMobileContext.mockResolvedValue(
      NextResponse.json({ error: "Unauthorized" }, { status: 401 })
    );

    const response = await GET();

    expect(response.status).toBe(401);
    expect(readDriverExpenses).not.toHaveBeenCalled();
  });

  it("refuses a role with neither submit nor approve", async () => {
    requireMobileContext.mockResolvedValue({
      ...driverContext,
      role: "dispatcher",
      driverId: null,
    });

    const response = await GET();

    expect(response.status).toBe(403);
    expect(readDriverExpenses).not.toHaveBeenCalled();
  });

  it("tells a driver they can submit — the client draws the form from this", async () => {
    const response = await GET();

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ...emptyPayload, canSubmit: true });
    expect(readDriverExpenses).toHaveBeenCalledWith(
      driverContext,
      { canApprove: false },
      {}
    );
  });

  it("tells an approver-only role it cannot submit", async () => {
    // An owner approves claims but never files one; drawing the form for them
    // would be a control that exists only to 403.
    requireMobileContext.mockResolvedValue({
      ...driverContext,
      role: "owner",
      driverId: null,
    });

    const response = await GET();

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      ...emptyPayload,
      canSubmit: false,
    });
    expect(readDriverExpenses).toHaveBeenCalledWith(
      expect.objectContaining({ role: "owner" }),
      { canApprove: true },
      {}
    );
  });

  it("captures unexpected failures without exposing error detail", async () => {
    const failure = new Error("database detail");
    readDriverExpenses.mockRejectedValue(failure);

    const response = await GET();

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: "Failed to load expenses" });
    expect(captureError).toHaveBeenCalledWith(failure, {
      scope: "api.mobile.finance.expenses.GET",
      extra: { orgId: "org-1" },
    });
  });
});

function submitRequest(overrides: Record<string, unknown> = {}) {
  return new NextRequest("https://example.com/api/mobile/v1/finance/expenses", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      requestId: "req-abcdefgh",
      category: "fuel",
      amountCents: 5_000,
      incurredOn: toDayStringUTC(new Date()),
      ...overrides,
    }),
  });
}

describe("POST /api/mobile/v1/finance/expenses", () => {
  it("refuses a role without expenses.submit — approvers cannot file claims", async () => {
    requireMobileContext.mockResolvedValue({
      ...driverContext,
      role: "owner",
      driverId: null,
    });

    const response = await POST(submitRequest());

    expect(response.status).toBe(403);
    expect(submitDriverExpense).not.toHaveBeenCalled();
  });

  it("maps no_driver_profile to HTTP 403", async () => {
    submitDriverExpense.mockResolvedValue({
      ok: false,
      reason: "no_driver_profile",
    });

    const response = await POST(submitRequest());

    expect(response.status).toBe(403);
  });

  it("maps load_not_found to HTTP 404", async () => {
    submitDriverExpense.mockResolvedValue({
      ok: false,
      reason: "load_not_found",
    });

    const response = await POST(submitRequest({ loadId: "load-x" }));

    expect(response.status).toBe(404);
  });

  it("maps idempotency_collision to HTTP 409 — the status the client's requestId rotation keys off", async () => {
    // apps/mobile expenseSubmitRecovery rotates the burned requestId ONLY on
    // a 409. If this mapping drifts to another status, the driver is stuck
    // resubmitting a dead id forever; this pins the cross-layer contract.
    submitDriverExpense.mockResolvedValue({
      ok: false,
      reason: "idempotency_collision",
    });

    const response = await POST(submitRequest());

    expect(response.status).toBe(409);
  });

  it("returns the created claim on success", async () => {
    const expense = { id: "expense-1", amountCents: 5_000 };
    submitDriverExpense.mockResolvedValue({
      ok: true,
      replayed: false,
      expense,
    });

    const response = await POST(submitRequest());

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      ok: true,
      replayed: false,
      expense,
    });
  });

  it("rejects an invalid body against the REAL schema before touching the db", async () => {
    const response = await POST(submitRequest({ amountCents: 0 }));

    expect(response.status).toBe(400);
    expect(submitDriverExpense).not.toHaveBeenCalled();
  });
});
