import { describe, expect, it } from "vitest";
import type { Load } from "@/lib/hooks/load-types";
import {
  canonicalLoadUpdateMerge,
  inverseLoadPatch,
  LoadMutationQueue,
  LoadMutationRevisionTracker,
  loadWireDateDay,
  optimisticLoadMerge,
} from "./load-cache-merge";
import { loadUpdateSchema } from "./validation";

function fixture(): Load {
  return {
    id: "load-1",
    customerName: "Old broker",
    customerId: "customer-1",
    customer: { id: "customer-1", name: "Old broker" } as Load["customer"],
    loadNumber: "OLD",
    status: "Pending",
    vehicleInfo: "Car",
    origin: "Old, NY",
    destination: "Old, NJ",
    originAddress: null,
    destinationAddress: null,
    pickupDate: "2026-08-10T00:00:00.000Z",
    boardPosition: null,
    delayReason: null,
    delayedAt: null,
    deliveryDate: null,
    promisedDeliveryDate: null,
    distanceMiles: null,
    vehicleCount: 1,
    dispatchDate: null,
    createdAt: "2026-08-01T00:00:00.000Z",
    paymentTerms: "Net 30",
    paymentMethod: "BILL",
    driverId: "driver-1",
    driver: { id: "driver-1", name: "Old driver" },
    driverAssigned: "Old driver",
    truckId: "truck-1",
    trailerId: "trailer-1",
    truck: { id: "truck-1", unitNumber: "T1" },
    trailer: { id: "trailer-1", unitNumber: "R1" },
    additionalNotes: null,
    vin: null,
    vehicleType: null,
    carrierName: null,
    carrierMC: null,
    sourceDocumentKey: null,
    contentHash: null,
    needsReview: false,
    financials: {
      id: "fin-1",
      grossRate: 100_00,
      driverPay: 70_00,
      netProfit: 30_00,
      invoiceStatus: "Pending",
      dueDate: null,
      invoiceNumber: null,
      paidDate: null,
    },
  };
}

describe("load cache merge", () => {
  it("normalizes cached ISO days into the strict PUT/Undo contract", () => {
    const pickupDate = loadWireDateDay("2026-08-10T00:00:00.000Z");
    const inverse = inverseLoadPatch(fixture(), {
      id: "load-1",
      pickupDate: "2026-08-12",
    });

    expect(pickupDate).toBe("2026-08-10");
    expect(inverse).toMatchObject({ id: "load-1", pickupDate: "2026-08-10" });
    const wire = { ...inverse };
    delete wire.__undo;
    expect(loadUpdateSchema.safeParse(wire).success).toBe(true);
  });
  it("keeps controlled non-money fields selected while clearing stale relation labels", () => {
    const merged = optimisticLoadMerge(fixture(), {
      id: "load-1",
      deliveryDate: "2026-08-12",
      paymentMethod: "COD",
      driverId: "driver-2",
      financials: { invoiceStatus: "Sent", grossRate: "999.00" },
    });

    expect(merged).toMatchObject({
      deliveryDate: "2026-08-12",
      paymentMethod: "COD",
      driverId: "driver-2",
      driver: null,
    });
    expect(merged.financials).toMatchObject({
      invoiceStatus: "Sent",
      grossRate: 100_00,
    });
  });

  it("merges canonical scalars without deleting GET-only joins", () => {
    const cached = fixture();
    const merged = canonicalLoadUpdateMerge(cached, {
      id: cached.id,
      paymentMethod: "COD",
      deliveryDate: "2026-08-12T00:00:00.000Z",
      financials: { ...cached.financials!, dueDate: "2026-08-20T00:00:00.000Z" },
    });

    expect(merged.order).toBe(cached.order);
    expect(merged.driver).toEqual(cached.driver);
    expect(merged.truck).toEqual(cached.truck);
    expect(merged.paymentMethod).toBe("COD");
    expect(merged.financials?.dueDate).toBe("2026-08-20T00:00:00.000Z");
  });

  it("drops a stale joined relation when the canonical id changes", () => {
    const cached = fixture();
    expect(canonicalLoadUpdateMerge(cached, {
      id: cached.id,
      customerId: "customer-2",
      customerName: "New broker",
    }).customer).toBeNull();
  });
});

describe("LoadMutationRevisionTracker", () => {
  it("marks an older same-load callback stale without coupling sibling loads", () => {
    const revisions = new LoadMutationRevisionTracker();
    const first = revisions.issue("load-a");
    const sibling = revisions.issue("load-b");
    const second = revisions.issue("load-a");

    expect(revisions.isLatest("load-a", first)).toBe(false);
    expect(revisions.isLatest("load-a", second)).toBe(true);
    expect(revisions.isLatest("load-b", sibling)).toBe(true);
  });

  it("does not let stale completion clear the current revision", () => {
    const revisions = new LoadMutationRevisionTracker();
    const first = revisions.issue("load-a");
    const second = revisions.issue("load-a");

    revisions.finish("load-a", first);
    expect(revisions.isLatest("load-a", second)).toBe(true);
    revisions.finish("load-a", second);
    expect(revisions.isLatest("load-a", second)).toBe(false);
  });
});

describe("LoadMutationQueue", () => {
  it("preserves operator action order for the same load even when the first request is slow", async () => {
    const queue = new LoadMutationQueue();
    const events: string[] = [];
    let releaseFirst: (() => void) | undefined;
    const first = queue.run("load-a", async () => {
      events.push("first:start");
      await new Promise<void>((resolve) => {
        releaseFirst = resolve;
      });
      events.push("first:end");
      return "first";
    });
    const second = queue.run("load-a", async () => {
      events.push("second:start");
      return "second";
    });

    await Promise.resolve();
    expect(events).toEqual(["first:start"]);
    releaseFirst?.();
    await expect(Promise.all([first, second])).resolves.toEqual(["first", "second"]);
    expect(events).toEqual(["first:start", "first:end", "second:start"]);
  });

  it("continues after a rejected write and does not serialize sibling loads", async () => {
    const queue = new LoadMutationQueue();
    const first = queue.run("load-a", async () => {
      throw new Error("rejected");
    });
    const second = queue.run("load-a", async () => "recovered");
    const sibling = queue.run("load-b", async () => "parallel");

    await expect(first).rejects.toThrow("rejected");
    await expect(second).resolves.toBe("recovered");
    await expect(sibling).resolves.toBe("parallel");
  });
});
