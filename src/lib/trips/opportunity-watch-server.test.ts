import type { Prisma } from "@prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ gate: vi.fn(), audit: vi.fn() }));
vi.mock("./settings", () => ({ requireTripWritesEnabledTx: mocks.gate }));
vi.mock("@/lib/audit", () => ({ logAction: mocks.audit }));

import {
  disableTripOpportunityWatchTx,
  dismissTripOpportunityAlertTx,
  putTripOpportunityWatchTx,
  TripOpportunityWatchError,
  viewTripOpportunityAlertTx,
} from "./opportunity-watch-server";

const now = new Date("2026-08-23T12:00:00.000Z");
const actor = {
  orgId: "org-a",
  userId: "user-a",
  email: "dispatcher@example.test",
  role: "dispatcher",
};
const input = {
  expectedVersion: null,
  cadenceMinutes: 60,
  maxIncrementalDistanceMeters: 200_000,
  minGrossPerIncrementalMileCents: 250,
  minConfirmedGrossCents: null,
  minDeadheadReductionMeters: null,
  maxAlertsPerRun: 3,
  alertTtlMinutes: 1_440,
};

function watchRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "watch-1",
    tripId: "trip-1",
    enabled: true,
    version: 1,
    cadenceMinutes: 60,
    maxIncrementalDistanceMeters: 200_000,
    minGrossPerIncrementalMileCents: 250,
    minConfirmedGrossCents: null,
    minDeadheadReductionMeters: null,
    maxAlertsPerRun: 3,
    alertTtlMinutes: 1_440,
    nextRunAt: now,
    lastRunAt: null,
    lastRunResultCode: null,
    lastAlertCount: null,
    consecutiveFailures: 0,
    disabledAt: null,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

beforeEach(() => vi.clearAllMocks());

describe("Trip opportunity watch server", () => {
  it("creates a same-org Planning watch with server-derived actor attribution", async () => {
    const findFirst = vi.fn().mockResolvedValueOnce(null);
    const create = vi.fn().mockResolvedValue(watchRow());
    const tx = {
      trip: { findFirst: vi.fn().mockResolvedValue({ id: "trip-1", status: "Planning" }) },
      tripOpportunityWatch: { findFirst, create },
    };
    const created = await putTripOpportunityWatchTx(
      tx as unknown as Prisma.TransactionClient,
      actor,
      "trip-1",
      input,
      now
    );
    expect(tx.trip.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: "trip-1", orgId: "org-a" },
    }));
    expect(create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        orgId: "org-a",
        tripId: "trip-1",
        createdByUserId: "user-a",
        updatedByUserId: "user-a",
        nextRunAt: now,
      }),
    }));
    expect(created).toMatchObject({
      id: "watch-1",
      source: "available_haulspan_loads",
      delivery: "in_app_only",
    });
    expect(mocks.audit).toHaveBeenCalledWith(actor, expect.objectContaining({
      action: "trip.opportunity_watch.upsert",
    }), tx);
  });

  it("fails closed on stale watch versions before an update", async () => {
    const updateMany = vi.fn();
    const tx = {
      trip: { findFirst: vi.fn().mockResolvedValue({ id: "trip-1", status: "Planning" }) },
      tripOpportunityWatch: {
        findFirst: vi.fn().mockResolvedValue(watchRow({ version: 3 })),
        updateMany,
      },
    };
    await expect(putTripOpportunityWatchTx(
      tx as unknown as Prisma.TransactionClient,
      actor,
      "trip-1",
      { ...input, expectedVersion: 2 },
      now
    )).rejects.toMatchObject({ code: "watch_stale", currentVersion: 3 });
    expect(updateMany).not.toHaveBeenCalled();
  });

  it("expires prior rule snapshots after an exact watch update", async () => {
    const watchUpdate = vi.fn().mockResolvedValue({ count: 1 });
    const alertUpdate = vi.fn().mockResolvedValue({ count: 2 });
    const findFirst = vi.fn()
      .mockResolvedValueOnce(watchRow())
      .mockResolvedValueOnce(watchRow({ version: 2 }));
    const tx = {
      trip: { findFirst: vi.fn().mockResolvedValue({ id: "trip-1", status: "Planning" }) },
      tripOpportunityWatch: { findFirst, updateMany: watchUpdate },
      tripOpportunityAlert: { updateMany: alertUpdate },
    };
    await putTripOpportunityWatchTx(
      tx as unknown as Prisma.TransactionClient,
      actor,
      "trip-1",
      { ...input, expectedVersion: 1, minGrossPerIncrementalMileCents: 300 },
      now
    );
    expect(alertUpdate).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        orgId: "org-a",
        watchId: "watch-1",
        status: { in: ["New", "Viewed"] },
      }),
      data: expect.objectContaining({ status: "Expired", expiredAt: now }),
    }));
    expect(watchUpdate.mock.invocationCallOrder[0])
      .toBeLessThan(alertUpdate.mock.invocationCallOrder[0]);
  });

  it("disables by exact tenant/version and terminalizes active alert snapshots", async () => {
    const updateMany = vi.fn().mockResolvedValue({ count: 1 });
    const expireAlerts = vi.fn().mockResolvedValue({ count: 2 });
    const findFirst = vi.fn()
      .mockResolvedValueOnce(watchRow())
      .mockResolvedValueOnce(watchRow({ enabled: false, version: 2, disabledAt: now }));
    const tx = {
      tripOpportunityWatch: { findFirst, updateMany },
      tripOpportunityAlert: { updateMany: expireAlerts },
    };
    await disableTripOpportunityWatchTx(
      tx as unknown as Prisma.TransactionClient,
      actor,
      "trip-1",
      1,
      now
    );
    expect(updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: "watch-1", orgId: "org-a", version: 1, enabled: true },
      data: expect.objectContaining({
        enabled: false,
        leaseUntil: null,
        leaseOwner: null,
        updatedByUserId: "user-a",
      }),
    }));
    expect(mocks.audit).toHaveBeenCalledWith(actor, expect.objectContaining({
      action: "trip.opportunity_watch.disable",
    }), tx);
    expect(expireAlerts).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: "Expired", expiredAt: now }),
    }));
  });

  it("heals active snapshots on an idempotent repeat disable", async () => {
    const expireAlerts = vi.fn().mockResolvedValue({ count: 1 });
    const tx = {
      tripOpportunityWatch: {
        findFirst: vi.fn().mockResolvedValue(watchRow({
          enabled: false,
          version: 2,
          disabledAt: now,
        })),
        updateMany: vi.fn(),
      },
      tripOpportunityAlert: { updateMany: expireAlerts },
    };
    await disableTripOpportunityWatchTx(
      tx as unknown as Prisma.TransactionClient,
      actor,
      "trip-1",
      2,
      now
    );
    expect(tx.tripOpportunityWatch.updateMany).not.toHaveBeenCalled();
    expect(expireAlerts).toHaveBeenCalledOnce();
  });

  it("views and dismisses with tenant/version/status CAS plus actor audit", async () => {
    const row = {
      id: "alert-1",
      tripId: "trip-1",
      loadId: "load-1",
      sourceFingerprint: "a".repeat(64),
      status: "New",
      version: 1,
      expiresAt: new Date(now.getTime() + 60_000),
      viewedAt: null,
    };
    const updateMany = vi.fn().mockResolvedValue({ count: 1 });
    const tx = {
      tripOpportunityAlert: {
        findFirst: vi.fn().mockResolvedValue(row),
        updateMany,
      },
    };
    await expect(viewTripOpportunityAlertTx(
      tx as unknown as Prisma.TransactionClient,
      actor,
      "alert-1",
      1,
      now
    )).resolves.toEqual({ id: "alert-1", status: "Viewed", version: 2 });
    expect(updateMany).toHaveBeenLastCalledWith(expect.objectContaining({
      where: expect.objectContaining({ orgId: "org-a", version: 1, status: { in: ["New"] } }),
      data: expect.objectContaining({ status: "Viewed", statusChangedByUserId: "user-a" }),
    }));
    expect(mocks.audit).toHaveBeenLastCalledWith(actor, expect.objectContaining({
      action: "trip.opportunity_alert.view",
    }), tx);

    tx.tripOpportunityAlert.findFirst.mockResolvedValueOnce({ ...row, status: "Viewed", viewedAt: now });
    await expect(dismissTripOpportunityAlertTx(
      tx as unknown as Prisma.TransactionClient,
      actor,
      "alert-1",
      1,
      now
    )).resolves.toMatchObject({ status: "Dismissed", version: 2 });
    expect(mocks.audit).toHaveBeenLastCalledWith(actor, expect.objectContaining({
      action: "trip.opportunity_alert.dismiss",
    }), tx);
  });

  it("does not disclose a cross-org alert id", async () => {
    const tx = {
      tripOpportunityAlert: { findFirst: vi.fn().mockResolvedValue(null) },
    };
    await expect(viewTripOpportunityAlertTx(
      tx as unknown as Prisma.TransactionClient,
      actor,
      "alert-other-org",
      1,
      now
    )).rejects.toBeInstanceOf(TripOpportunityWatchError);
  });
});
