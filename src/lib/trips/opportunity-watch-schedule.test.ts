import type { Prisma } from "@prisma/client";
import { describe, expect, it, vi } from "vitest";
import {
  advanceTripOpportunityWatch,
  claimTripOpportunityWatchTx,
  disableClaimedTripOpportunityWatchTx,
  expireTripOpportunityAlertsTx,
  findDueTripOpportunityWatchesTx,
  settleTripOpportunityWatchTx,
} from "./opportunity-watch-schedule";

const now = new Date("2026-08-23T12:00:00.000Z");

describe("Trip opportunity watch scheduling", () => {
  it("scopes and bounds the advisory due page", async () => {
    const findMany = vi.fn().mockResolvedValue([]);
    await findDueTripOpportunityWatchesTx({
      tripOpportunityWatch: { findMany },
    } as unknown as Prisma.TransactionClient, "org-a", now, 5);
    expect(findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { orgId: "org-a", enabled: true, nextRunAt: { lte: now } },
      take: 5,
    }));
    expect(() => findDueTripOpportunityWatchesTx(
      {} as Prisma.TransactionClient,
      "org-a",
      now,
      26
    )).toThrow(/between 1 and 25/);
  });

  it("lets exactly one of two workers claim a never-leased row", async () => {
    let leaseOwner: string | null = null;
    let leaseUntil: Date | null = null;
    const updateMany = vi.fn(async ({ where, data }) => {
      const leaseAvailable =
        leaseUntil === null || leaseUntil < (where.OR[1].leaseUntil.lt as Date);
      if (!leaseAvailable) return { count: 0 };
      leaseOwner = data.leaseOwner;
      leaseUntil = data.leaseUntil;
      return { count: 1 };
    });
    const tx = { tripOpportunityWatch: { updateMany } } as unknown as Prisma.TransactionClient;
    const lease = new Date(now.getTime() + 60_000);
    const outcomes = await Promise.all([
      claimTripOpportunityWatchTx(tx, {
        orgId: "org-a",
        watchId: "watch-1",
        expectedVersion: 3,
        now,
        leaseUntil: lease,
        leaseOwner: "worker-a",
      }),
      claimTripOpportunityWatchTx(tx, {
        orgId: "org-a",
        watchId: "watch-1",
        expectedVersion: 3,
        now,
        leaseUntil: lease,
        leaseOwner: "worker-b",
      }),
    ]);
    expect(outcomes.filter(Boolean)).toHaveLength(1);
    expect(leaseOwner).toMatch(/^worker-[ab]$/);
    expect(updateMany.mock.calls[0][0].where.OR).toEqual([
      { leaseUntil: null },
      { leaseUntil: { lt: now } },
    ]);
  });

  it("settles only the exact tenant/version/lease and records typed outcomes", async () => {
    const updateMany = vi.fn().mockResolvedValue({ count: 1 });
    const settled = await settleTripOpportunityWatchTx({
      tripOpportunityWatch: { updateMany },
    } as unknown as Prisma.TransactionClient, {
      orgId: "org-a",
      watchId: "watch-1",
      expectedVersion: 4,
      leaseOwner: "worker-a",
      now,
      nextRunAt: advanceTripOpportunityWatch(now, 60),
      resultCode: "alerted",
      alertCount: 2,
    });
    expect(settled).toBe(true);
    expect(updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        orgId: "org-a",
        version: 4,
        leaseOwner: "worker-a",
      }),
      data: expect.objectContaining({
        lastRunResultCode: "alerted",
        lastAlertCount: 2,
        consecutiveFailures: 0,
        leaseOwner: null,
      }),
    }));
  });

  it("expires a bounded active set without touching accepted/dismissed rows", async () => {
    const findMany = vi.fn().mockResolvedValue([{ id: "alert-1" }]);
    const updateMany = vi.fn().mockResolvedValue({ count: 1 });
    const count = await expireTripOpportunityAlertsTx({
      tripOpportunityAlert: { findMany, updateMany },
    } as unknown as Prisma.TransactionClient, "org-a", now);
    expect(count).toBe(1);
    expect(findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: {
        orgId: "org-a",
        status: { in: ["New", "Viewed"] },
        expiresAt: { lte: now },
      },
      take: 100,
    }));
    expect(updateMany).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        status: "Expired",
        statusChangedByUserId: null,
      }),
    }));
  });

  it("auto-disables only the exact held lease with system attribution", async () => {
    const updateMany = vi.fn().mockResolvedValue({ count: 1 });
    await expect(disableClaimedTripOpportunityWatchTx({
      tripOpportunityWatch: { updateMany },
    } as unknown as Prisma.TransactionClient, {
      orgId: "org-a",
      watchId: "watch-1",
      expectedVersion: 4,
      leaseOwner: "worker-a",
      systemUserId: "system:trip-opportunity-watch",
      now,
    })).resolves.toBe(true);
    expect(updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        orgId: "org-a",
        version: 4,
        leaseOwner: "worker-a",
        enabled: true,
      }),
      data: expect.objectContaining({
        enabled: false,
        disabledAt: now,
        lastRunResultCode: "trip_unavailable",
        updatedByUserId: "system:trip-opportunity-watch",
        version: { increment: 1 },
        leaseOwner: null,
      }),
    }));
  });
});
