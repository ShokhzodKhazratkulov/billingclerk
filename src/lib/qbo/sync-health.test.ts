/**
 * QBO retry backoff + dead-letter (P2-4) — unit tests for sync-health.ts.
 *
 * Seam: the module talks to the DB through withOrg (@/lib/with-org) and to Sentry
 * through captureError (@/lib/observe); we mock both and drive withOrg's callback
 * with a fake tx so the update / findMany / deleteMany paths execute and we assert
 * on what was written — mirroring the vi.mock seam in invoice-sync.test.ts. audit
 * (logAction) is NOT mocked: it lands on the fake tx's auditLog.create, so we can
 * assert the recorded action there.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

// --- Observability seam (swallow so nothing reaches Sentry) -----------------
const captureError = vi.fn();
vi.mock("@/lib/observe", () => ({
  captureError: (...a: unknown[]) => captureError(...a),
}));

// --- DB seam: withOrg(orgId, fn) runs fn with a fake tx ---------------------
const finUpdate = vi.fn();
const finFindMany = vi.fn();
const finUpdateMany = vi.fn();
const settlementUpdate = vi.fn();
const settlementFindMany = vi.fn();
const settlementUpdateMany = vi.fn();
const orgConfigDeleteMany = vi.fn();
const auditCreate = vi.fn();
// When true, withOrg itself throws (simulate a DB/connection failure) so we can
// assert recordPushFailure's fail-open behavior.
let withOrgThrows = false;
vi.mock("@/lib/with-org", () => ({
  withOrg: (_orgId: string, fn: (tx: unknown) => unknown) => {
    if (withOrgThrows) throw new Error("DB down");
    return fn({
      financials: {
        update: (...a: unknown[]) => finUpdate(...a),
        findMany: (...a: unknown[]) => finFindMany(...a),
        updateMany: (...a: unknown[]) => finUpdateMany(...a),
      },
      settlement: {
        update: (...a: unknown[]) => settlementUpdate(...a),
        findMany: (...a: unknown[]) => settlementFindMany(...a),
        updateMany: (...a: unknown[]) => settlementUpdateMany(...a),
      },
      orgConfig: { deleteMany: (...a: unknown[]) => orgConfigDeleteMany(...a) },
      auditLog: { create: (...a: unknown[]) => auditCreate(...a) },
    });
  },
}));

import {
  QBO_MAX_ATTEMPTS,
  qboBackoffMs,
  recordPushFailure,
  getSyncHealth,
  retryPush,
  resetQboRefs,
} from "./sync-health";

beforeEach(() => {
  captureError.mockReset();
  finUpdate.mockReset();
  finFindMany.mockReset();
  finUpdateMany.mockReset();
  settlementUpdate.mockReset();
  settlementFindMany.mockReset();
  settlementUpdateMany.mockReset();
  orgConfigDeleteMany.mockReset();
  auditCreate.mockReset();
  auditCreate.mockResolvedValue({});
  withOrgThrows = false;
});

const DAY = 24 * 60 * 60 * 1000;

// ---------------------------------------------------------------------------
describe("qboBackoffMs — day-granularity backoff, 7-day cap", () => {
  it("1 → +1 day", () => {
    expect(qboBackoffMs(1)).toBe(DAY);
    expect(qboBackoffMs(1)).toBe(86_400_000);
  });
  it("2 → +2 days", () => {
    expect(qboBackoffMs(2)).toBe(2 * DAY);
    expect(qboBackoffMs(2)).toBe(172_800_000);
  });
  it("3 → +4 days", () => {
    expect(qboBackoffMs(3)).toBe(4 * DAY);
    expect(qboBackoffMs(3)).toBe(345_600_000);
  });
  it("4 → +7 days (capped, would be 8d uncapped)", () => {
    expect(qboBackoffMs(4)).toBe(7 * DAY);
    expect(qboBackoffMs(4)).toBe(604_800_000);
  });
  it("5+ stays at the 7-day cap", () => {
    expect(qboBackoffMs(5)).toBe(604_800_000);
    expect(qboBackoffMs(10)).toBe(604_800_000);
  });
  it("0 / negative clamp to the attempt-1 value (never < 1 day, never negative)", () => {
    expect(qboBackoffMs(0)).toBe(DAY);
    expect(qboBackoffMs(-3)).toBe(DAY);
  });
});

// ---------------------------------------------------------------------------
describe("recordPushFailure — increment + backoff stamp", () => {
  it("invoice: increments qboAttempts and stamps a future qboNextAttemptAt", async () => {
    finUpdate
      .mockResolvedValueOnce({ qboAttempts: 2 }) // the increment read-back
      .mockResolvedValueOnce({}); // the stamp write
    const before = Date.now();
    const attempts = await recordPushFailure("org1", "invoice", "fin_1");
    expect(attempts).toBe(2);

    // First call incremented the counter on Financials.
    const incCall = finUpdate.mock.calls[0][0] as { where: unknown; data: unknown };
    expect(incCall.data).toEqual({ qboAttempts: { increment: 1 } });

    // Second call stamped nextAttemptAt in the future (= now + backoff(2) ≈ +2d).
    const stampCall = finUpdate.mock.calls[1][0] as { data: { qboNextAttemptAt: Date } };
    const stamped = stampCall.data.qboNextAttemptAt.getTime();
    expect(stamped).toBeGreaterThanOrEqual(before + 2 * DAY);
  });

  it("bill: increments qboAttempts on Settlement + stamps the backoff", async () => {
    settlementUpdate
      .mockResolvedValueOnce({ qboAttempts: 1 })
      .mockResolvedValueOnce({});
    const before = Date.now();
    const attempts = await recordPushFailure("org1", "bill", "settle_1");
    expect(attempts).toBe(1);
    const incCall = settlementUpdate.mock.calls[0][0] as { data: unknown };
    expect(incCall.data).toEqual({ qboAttempts: { increment: 1 } });
    const stampCall = settlementUpdate.mock.calls[1][0] as { data: { qboNextAttemptAt: Date } };
    expect(stampCall.data.qboNextAttemptAt.getTime()).toBeGreaterThanOrEqual(before + DAY);
  });

  it("fail-open: a DB error resolves to 0 and captures (never throws)", async () => {
    withOrgThrows = true;
    const attempts = await recordPushFailure("org1", "invoice", "fin_1");
    expect(attempts).toBe(0);
    expect(captureError).toHaveBeenCalledWith(
      expect.any(Error),
      expect.objectContaining({ scope: "qbo.recordPushFailure" })
    );
  });
});

// ---------------------------------------------------------------------------
describe("getSyncHealth — error/dead-letter surface", () => {
  function invoiceErrorRow(over: Record<string, unknown> = {}) {
    return {
      id: "fin_1",
      loadId: "load_1",
      qboLastError: "boom",
      qboAttempts: 1,
      qboNextAttemptAt: new Date("2026-07-09T00:00:00.000Z"),
      qboSyncedAt: null,
      load: { loadNumber: "L-42", customerName: "TMC Logistics" },
      ...over,
    };
  }
  function billErrorRow(over: Record<string, unknown> = {}) {
    return {
      id: "settle_1",
      statementNumber: 3,
      payrollId: "2026-26",
      qboLastError: "kaboom",
      qboAttempts: 1,
      qboNextAttemptAt: new Date("2026-07-09T00:00:00.000Z"),
      qboSyncedAt: null,
      driver: { name: "Ivan D" },
      ...over,
    };
  }

  it("returns the flattened shape + selects on qboStatus:'Error' (positive equality, C-1 safe)", async () => {
    finFindMany.mockResolvedValue([invoiceErrorRow()]);
    settlementFindMany.mockResolvedValue([billErrorRow()]);

    const health = await getSyncHealth("org1");

    // Positive equality selection — no {not:} anywhere.
    const invWhere = (finFindMany.mock.calls[0][0] as { where: Record<string, unknown> }).where;
    expect(invWhere.qboStatus).toBe("Error");
    const billWhere = (settlementFindMany.mock.calls[0][0] as { where: Record<string, unknown> }).where;
    expect(billWhere.qboStatus).toBe("Error");

    expect(health.invoices[0]).toEqual({
      id: "fin_1",
      loadId: "load_1",
      loadNumber: "L-42",
      customerName: "TMC Logistics",
      qboLastError: "boom",
      qboAttempts: 1,
      qboNextAttemptAt: new Date("2026-07-09T00:00:00.000Z"),
      qboSyncedAt: null,
      deadLettered: false,
    });
    expect(health.bills[0]).toEqual({
      id: "settle_1",
      statementNumber: 3,
      payrollId: "2026-26",
      driverName: "Ivan D",
      qboLastError: "kaboom",
      qboAttempts: 1,
      qboNextAttemptAt: new Date("2026-07-09T00:00:00.000Z"),
      qboSyncedAt: null,
      deadLettered: false,
    });
    expect(health.counts).toEqual({ invoiceErrors: 1, billErrors: 1, deadLettered: 0 });
  });

  it("flags deadLettered once attempts reach QBO_MAX_ATTEMPTS (5)", async () => {
    finFindMany.mockResolvedValue([
      invoiceErrorRow({ id: "fin_dead", qboAttempts: QBO_MAX_ATTEMPTS }),
      invoiceErrorRow({ id: "fin_live", qboAttempts: 4 }),
    ]);
    settlementFindMany.mockResolvedValue([billErrorRow({ qboAttempts: QBO_MAX_ATTEMPTS })]);

    const health = await getSyncHealth("org1");
    expect(health.invoices.find((r) => r.id === "fin_dead")!.deadLettered).toBe(true);
    expect(health.invoices.find((r) => r.id === "fin_live")!.deadLettered).toBe(false);
    expect(health.bills[0].deadLettered).toBe(true);
    // 1 dead invoice + 1 dead bill.
    expect(health.counts.deadLettered).toBe(2);
  });

  it("caps each list at 100 (take:100, most-recent first)", async () => {
    finFindMany.mockResolvedValue([]);
    settlementFindMany.mockResolvedValue([]);
    await getSyncHealth("org1");
    expect((finFindMany.mock.calls[0][0] as { take: number }).take).toBe(100);
    expect((settlementFindMany.mock.calls[0][0] as { take: number }).take).toBe(100);
  });

  it("empty backlog → zero counts + empty lists (dormancy-adjacent shape)", async () => {
    finFindMany.mockResolvedValue([]);
    settlementFindMany.mockResolvedValue([]);
    const health = await getSyncHealth("org1");
    expect(health.invoices).toEqual([]);
    expect(health.bills).toEqual([]);
    expect(health.counts).toEqual({ invoiceErrors: 0, billErrors: 0, deadLettered: 0 });
  });
});

// ---------------------------------------------------------------------------
describe("retryPush — reset the retry budget, keep the row visible", () => {
  it("invoice: resets ONLY qboAttempts + qboNextAttemptAt (qboStatus/error untouched)", async () => {
    finUpdateMany.mockResolvedValue({ count: 1 });
    const found = await retryPush("org1", "invoice", "fin_1");
    expect(found).toBe(true);
    const call = finUpdateMany.mock.calls[0][0] as {
      where: Record<string, unknown>;
      data: Record<string, unknown>;
    };
    // Scoped to id + org (tenant-safe even under RLS).
    expect(call.where).toEqual({ id: "fin_1", orgId: "org1" });
    // Only the retry budget is reset — NOT qboStatus / qboLastError (row stays in
    // the Error view until it actually succeeds).
    expect(call.data).toEqual({ qboAttempts: 0, qboNextAttemptAt: null });
    expect(call.data).not.toHaveProperty("qboStatus");
    expect(call.data).not.toHaveProperty("qboLastError");
  });

  it("bill: resets on Settlement", async () => {
    settlementUpdateMany.mockResolvedValue({ count: 1 });
    const found = await retryPush("org1", "bill", "settle_1");
    expect(found).toBe(true);
    const call = settlementUpdateMany.mock.calls[0][0] as { data: Record<string, unknown> };
    expect(call.data).toEqual({ qboAttempts: 0, qboNextAttemptAt: null });
  });

  it("not found → false (no matching row), no audit", async () => {
    finUpdateMany.mockResolvedValue({ count: 0 });
    const actor = { orgId: "org1", userId: "u1", email: "u@x.com", role: "owner" };
    const found = await retryPush("org1", "invoice", "missing", actor, "POST /api/qbo/retry");
    expect(found).toBe(false);
    expect(auditCreate).not.toHaveBeenCalled();
  });

  it("audits qbo.retry (human actor) inside the same tx when found + actor passed", async () => {
    finUpdateMany.mockResolvedValue({ count: 1 });
    const actor = { orgId: "org1", userId: "u1", email: "u@x.com", role: "owner" };
    await retryPush("org1", "invoice", "fin_1", actor, "POST /api/qbo/retry");
    expect(auditCreate).toHaveBeenCalledTimes(1);
    const data = (auditCreate.mock.calls[0][0] as { data: Record<string, unknown> }).data;
    expect(data.action).toBe("qbo.retry");
    expect(data.entityType).toBe("Financials");
    expect(data.entityId).toBe("fin_1");
    expect(data.userEmail).toBe("u@x.com"); // human actor, not the qbo-sync system actor
  });
});

// ---------------------------------------------------------------------------
describe("resetQboRefs — clear the three cached ref keys", () => {
  it("deletes exactly qbo_item_ref, qbo_bill_account_ref, qbo_truck_class_refs", async () => {
    orgConfigDeleteMany.mockResolvedValue({ count: 3 });
    const cleared = await resetQboRefs("org1");
    expect(cleared).toBe(3);
    const where = (orgConfigDeleteMany.mock.calls[0][0] as { where: { key: { in: string[] } } })
      .where;
    expect(where.key.in).toEqual([
      "qbo_item_ref",
      "qbo_bill_account_ref",
      "qbo_truck_class_refs",
    ]);
  });

  it("audits qbo.refs_reset with the deleted count when an actor is passed", async () => {
    orgConfigDeleteMany.mockResolvedValue({ count: 2 });
    const actor = { orgId: "org1", userId: "u1", email: "u@x.com", role: "owner" };
    await resetQboRefs("org1", actor, "POST /api/qbo/reset-refs");
    const data = (auditCreate.mock.calls[0][0] as { data: Record<string, unknown> }).data;
    expect(data.action).toBe("qbo.refs_reset");
    // changes.after.cleared carries the count (JSON-stringified by logAction).
    expect(String(data.changes)).toContain("\"cleared\":2");
  });
});
