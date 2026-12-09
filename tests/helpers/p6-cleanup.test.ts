import { describe, expect, it, vi } from "vitest";
import {
  deleteLoadsWithP6Mirrors,
  type P6CleanupClient,
} from "./p6-cleanup";

type CallName =
  | "load.findMany"
  | "order.updateMany"
  | "loadCompensation.deleteMany"
  | "orderFinancials.deleteMany"
  | "financials.deleteMany"
  | "vehicle.deleteMany"
  | "load.deleteMany"
  | "order.deleteMany";

type RecordedCall = { name: CallName; args: unknown };
type PendingCall = { name: CallName; release: () => void };

class CallHarness {
  readonly calls: RecordedCall[] = [];
  private readonly pending: PendingCall[] = [];

  constructor(private readonly staged: boolean) {}

  record<T>(name: CallName, args: unknown, result: T): Promise<T> {
    this.calls.push({ name, args });
    if (!this.staged) return Promise.resolve(result);

    return new Promise<T>((resolve) => {
      this.pending.push({ name, release: () => resolve(result) });
    });
  }

  async releaseNext(expectedName: CallName): Promise<void> {
    const next = this.pending.shift();
    if (!next) throw new Error(`No pending call; expected ${expectedName}`);
    if (next.name !== expectedName) {
      throw new Error(`Expected pending ${expectedName}, received ${next.name}`);
    }
    next.release();
    await Promise.resolve();
  }
}

type StubOptions = {
  targetLoads?: Array<{ id: string; orderId: string | null }>;
  referencedLoads?: Array<{ id: string; orderId: string | null }>;
  staged?: boolean;
};

function createStub(options: StubOptions = {}): {
  client: P6CleanupClient;
  harness: CallHarness;
} {
  const harness = new CallHarness(options.staged ?? false);
  let loadFindCount = 0;

  // Keep the mocks structurally compatible with Prisma's generic delegates;
  // their implementations still accept only unknown input at this test edge.
  const loadFindMany = vi.fn();
  loadFindMany.mockImplementation((args: unknown) => {
    const result =
      loadFindCount++ === 0 ? (options.targetLoads ?? []) : (options.referencedLoads ?? []);
    return harness.record("load.findMany", args, result);
  });
  const orderUpdateMany = vi.fn();
  orderUpdateMany.mockImplementation((args: unknown) =>
    harness.record("order.updateMany", args, { count: 0 })
  );
  const loadCompensationDeleteMany = vi.fn();
  loadCompensationDeleteMany.mockImplementation((args: unknown) =>
    harness.record("loadCompensation.deleteMany", args, { count: 0 })
  );
  const orderFinancialsDeleteMany = vi.fn();
  orderFinancialsDeleteMany.mockImplementation((args: unknown) =>
    harness.record("orderFinancials.deleteMany", args, { count: 0 })
  );
  const financialsDeleteMany = vi.fn();
  financialsDeleteMany.mockImplementation((args: unknown) =>
    harness.record("financials.deleteMany", args, { count: 0 })
  );
  const vehicleDeleteMany = vi.fn();
  vehicleDeleteMany.mockImplementation((args: unknown) =>
    harness.record("vehicle.deleteMany", args, { count: 0 })
  );
  const loadDeleteMany = vi.fn();
  loadDeleteMany.mockImplementation((args: unknown) =>
    harness.record("load.deleteMany", args, { count: 0 })
  );
  const orderDeleteMany = vi.fn();
  orderDeleteMany.mockImplementation((args: unknown) =>
    harness.record("order.deleteMany", args, { count: 0 })
  );

  const client = {
    load: { findMany: loadFindMany, deleteMany: loadDeleteMany },
    order: { updateMany: orderUpdateMany, deleteMany: orderDeleteMany },
    loadCompensation: { deleteMany: loadCompensationDeleteMany },
    orderFinancials: { deleteMany: orderFinancialsDeleteMany },
    financials: { deleteMany: financialsDeleteMany },
    vehicle: { deleteMany: vehicleDeleteMany },
  } satisfies P6CleanupClient;

  return { client, harness };
}

describe("deleteLoadsWithP6Mirrors", () => {
  it("awaits the exact P6 order after proving every Order is exclusively targeted", async () => {
    const requestedIds = ["load-a", "load-foreign", "load-b"];
    const { client, harness } = createStub({
      staged: true,
      targetLoads: [
        { id: "load-a", orderId: "order-a" },
        { id: "load-b", orderId: "order-b" },
      ],
      referencedLoads: [],
    });
    const expectedNames: CallName[] = [
      "load.findMany",
      "load.findMany",
      "order.updateMany",
      "loadCompensation.deleteMany",
      "orderFinancials.deleteMany",
      "financials.deleteMany",
      "vehicle.deleteMany",
      "load.deleteMany",
      "order.deleteMany",
    ];

    const cleanup = deleteLoadsWithP6Mirrors(client, "org-a", requestedIds);
    for (let index = 0; index < expectedNames.length; index += 1) {
      expect(harness.calls.map((call) => call.name)).toEqual(expectedNames.slice(0, index + 1));
      await harness.releaseNext(expectedNames[index]);
    }
    await cleanup;

    const loadIds = ["load-a", "load-b"];
    const orderIds = ["order-a", "order-b"];
    expect(harness.calls).toEqual([
      {
        name: "load.findMany",
        args: {
          where: { orgId: "org-a", id: { in: requestedIds } },
          select: { id: true, orderId: true },
        },
      },
      {
        name: "load.findMany",
        args: {
          where: {
            orgId: "org-a",
            orderId: { in: orderIds },
            id: { notIn: loadIds },
          },
          select: { id: true, orderId: true },
        },
      },
      {
        name: "order.updateMany",
        args: {
          where: { orgId: "org-a", id: { in: orderIds } },
          data: { allocationStatus: "Draft" },
        },
      },
      {
        name: "loadCompensation.deleteMany",
        args: { where: { orgId: "org-a", loadId: { in: loadIds } } },
      },
      {
        name: "orderFinancials.deleteMany",
        args: { where: { orgId: "org-a", orderId: { in: orderIds } } },
      },
      {
        name: "financials.deleteMany",
        args: { where: { orgId: "org-a", loadId: { in: loadIds } } },
      },
      {
        name: "vehicle.deleteMany",
        args: { where: { orgId: "org-a", orderId: { in: orderIds } } },
      },
      {
        name: "load.deleteMany",
        args: { where: { orgId: "org-a", id: { in: loadIds } } },
      },
      {
        name: "order.deleteMany",
        args: { where: { orgId: "org-a", id: { in: orderIds } } },
      },
    ]);
  });

  it("rejects a partial shared-Order cleanup before any mutation", async () => {
    const { client, harness } = createStub({
      targetLoads: [{ id: "load-a", orderId: "order-shared" }],
      referencedLoads: [{ id: "load-b", orderId: "order-shared" }],
    });

    await expect(
      deleteLoadsWithP6Mirrors(client, "org-a", ["load-a"])
    ).rejects.toThrow("P6 cleanup refused partial deletion for shared Order(s): order-shared");

    expect(harness.calls).toEqual([
      {
        name: "load.findMany",
        args: {
          where: { orgId: "org-a", id: { in: ["load-a"] } },
          select: { id: true, orderId: true },
        },
      },
      {
        name: "load.findMany",
        args: {
          where: {
            orgId: "org-a",
            orderId: { in: ["order-shared"] },
            id: { notIn: ["load-a"] },
          },
          select: { id: true, orderId: true },
        },
      },
    ]);
  });

  it("uses the fetched tenant rows for all-org cleanup when IDs are omitted", async () => {
    const { client, harness } = createStub({
      targetLoads: [
        { id: "load-a", orderId: "order-a" },
        { id: "load-b", orderId: null },
      ],
    });

    await deleteLoadsWithP6Mirrors(client, "org-all");

    expect(harness.calls[0]).toEqual({
      name: "load.findMany",
      args: { where: { orgId: "org-all" }, select: { id: true, orderId: true } },
    });
    expect(harness.calls.find((call) => call.name === "load.deleteMany")).toEqual({
      name: "load.deleteMany",
      args: { where: { orgId: "org-all", id: { in: ["load-a", "load-b"] } } },
    });
  });

  it("does nothing for an explicit empty requested-ID list", async () => {
    const { client, harness } = createStub();
    await deleteLoadsWithP6Mirrors(client, "org-empty", []);
    expect(harness.calls).toEqual([]);
  });

  it("stops after the scoped lookup when no target rows exist", async () => {
    const { client, harness } = createStub();
    await deleteLoadsWithP6Mirrors(client, "org-empty");
    expect(harness.calls).toEqual([
      {
        name: "load.findMany",
        args: { where: { orgId: "org-empty" }, select: { id: true, orderId: true } },
      },
    ]);
  });

  it("skips Order-only steps when target Loads have no Order", async () => {
    const { client, harness } = createStub({
      targetLoads: [{ id: "legacy-load", orderId: null }],
    });

    await deleteLoadsWithP6Mirrors(client, "org-legacy", ["legacy-load", "missing"]);

    expect(harness.calls).toEqual([
      {
        name: "load.findMany",
        args: {
          where: { orgId: "org-legacy", id: { in: ["legacy-load", "missing"] } },
          select: { id: true, orderId: true },
        },
      },
      {
        name: "loadCompensation.deleteMany",
        args: { where: { orgId: "org-legacy", loadId: { in: ["legacy-load"] } } },
      },
      {
        name: "financials.deleteMany",
        args: { where: { orgId: "org-legacy", loadId: { in: ["legacy-load"] } } },
      },
      {
        name: "load.deleteMany",
        args: { where: { orgId: "org-legacy", id: { in: ["legacy-load"] } } },
      },
    ]);
  });
});
