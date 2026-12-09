import type { Prisma } from "@prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  gate: vi.fn(),
  accept: vi.fn(),
  audit: vi.fn(),
}));
vi.mock("./settings", () => ({ requireTripWritesEnabledTx: mocks.gate }));
vi.mock("./opportunity-accept-server", () => ({
  acceptTripOpportunity: mocks.accept,
}));
vi.mock("@/lib/audit", () => ({ logAction: mocks.audit }));

import { acceptTripOpportunityAlertTx } from "./opportunity-watch-accept-server";
import { TripOpportunityWatchError } from "./opportunity-watch-server";

const now = new Date("2026-08-23T12:00:00.000Z");
const actor = {
  orgId: "org-a",
  userId: "user-a",
  email: "dispatcher@example.test",
  role: "dispatcher",
};
const alert = {
  id: "alert-1",
  tripId: "trip-1",
  loadId: "load-1",
  tripVersion: 7,
  sourceFingerprint: "a".repeat(64),
  status: "New",
  version: 1,
  expiresAt: new Date(now.getTime() + 60_000),
  viewedAt: null,
};
const tripReceipt = {
  tripId: "trip-1",
  tripNumber: "T-1",
  status: "Planning",
  version: 8,
  effect: "load_added",
};

function client(found: typeof alert | null = alert, count = 1) {
  return {
    tripOpportunityAlert: {
      findFirst: vi.fn().mockResolvedValue(found),
      updateMany: vi.fn().mockResolvedValue({ count }),
    },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.accept.mockResolvedValue({ ok: true, receipt: tripReceipt });
});

describe("atomic Trip opportunity alert accept", () => {
  it("derives Trip/load/source facts from the tenant alert and CASes after acceptance", async () => {
    const tx = client();
    const result = await acceptTripOpportunityAlertTx(
      tx as unknown as Prisma.TransactionClient,
      actor,
      "alert-1",
      { requestId: "request-1", expectedVersion: 1 },
      now
    );
    expect(mocks.gate).toHaveBeenCalledWith(tx, "org-a");
    expect(tx.tripOpportunityAlert.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: "alert-1", orgId: "org-a" },
    }));
    expect(mocks.accept).toHaveBeenCalledWith(tx, actor, "trip-1", {
      requestId: "request-1",
      expectedVersion: 7,
      loadId: "load-1",
      sourceFingerprint: "a".repeat(64),
    });
    expect(tx.tripOpportunityAlert.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        id: "alert-1",
        orgId: "org-a",
        version: 1,
        status: { in: ["New", "Viewed"] },
        expiresAt: { gt: now },
      }),
      data: expect.objectContaining({
        status: "Accepted",
        statusChangedByUserId: "user-a",
        version: { increment: 1 },
      }),
    }));
    expect(result).toEqual({
      ok: true,
      receipt: {
        trip: tripReceipt,
        alert: { id: "alert-1", status: "Accepted", version: 2 },
      },
    });
  });

  it("replays the combined receipt after a lost ACK without another alert write", async () => {
    const tx = client({ ...alert, status: "Accepted", version: 2 });
    const result = await acceptTripOpportunityAlertTx(
      tx as unknown as Prisma.TransactionClient,
      actor,
      "alert-1",
      { requestId: "request-1", expectedVersion: 1 },
      now
    );
    expect(mocks.accept).toHaveBeenCalledOnce();
    expect(tx.tripOpportunityAlert.updateMany).not.toHaveBeenCalled();
    expect(mocks.audit).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      ok: true,
      receipt: { alert: { status: "Accepted", version: 2 } },
    });
  });

  it("lets the canonical request store reject a different replay request id", async () => {
    mocks.accept.mockResolvedValueOnce({
      ok: false,
      code: "idempotency_collision",
      message: "collision",
    });
    const tx = client({ ...alert, status: "Accepted", version: 2 });
    const result = await acceptTripOpportunityAlertTx(
      tx as unknown as Prisma.TransactionClient,
      actor,
      "alert-1",
      { requestId: "different-request", expectedVersion: 1 },
      now
    );
    expect(result).toMatchObject({ ok: false, code: "idempotency_collision" });
    expect(tx.tripOpportunityAlert.updateMany).not.toHaveBeenCalled();
  });

  it("throws after a post-accept CAS loss so withOrg rolls back the Trip write", async () => {
    const tx = client(alert, 0);
    await expect(acceptTripOpportunityAlertTx(
      tx as unknown as Prisma.TransactionClient,
      actor,
      "alert-1",
      { requestId: "request-1", expectedVersion: 1 },
      now
    )).rejects.toMatchObject({ code: "alert_stale" });
    expect(mocks.accept).toHaveBeenCalledOnce();
    expect(mocks.audit).not.toHaveBeenCalled();
  });

  it("fails closed on cross-tenant ids and invalid shared-command effects", async () => {
    await expect(acceptTripOpportunityAlertTx(
      client(null) as unknown as Prisma.TransactionClient,
      actor,
      "alert-other-org",
      { requestId: "request-1", expectedVersion: 1 },
      now
    )).rejects.toBeInstanceOf(TripOpportunityWatchError);
    expect(mocks.accept).not.toHaveBeenCalled();

    mocks.accept.mockResolvedValueOnce({
      ok: true,
      receipt: { ...tripReceipt, effect: "load_removed" },
    });
    await expect(acceptTripOpportunityAlertTx(
      client() as unknown as Prisma.TransactionClient,
      actor,
      "alert-1",
      { requestId: "request-1", expectedVersion: 1 },
      now
    )).rejects.toThrow(/invalid command effect/);
  });
});
