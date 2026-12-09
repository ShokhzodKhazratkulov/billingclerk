import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { lockAndReadLoadUpdateTx } from "./update-lock";

function sqlText(value: unknown): string {
  if (value && typeof value === "object" && "strings" in value) {
    return (value as { strings: readonly string[] }).strings.join("?");
  }
  return String(value);
}

function load(driverId: string | null, orderId: string | null = "order_1") {
  return {
    id: "load_1",
    orgId: "org_1",
    driverId,
    orderId,
    financials: null,
    driverWorkflow: null,
    order: { _count: { loads: 1 } },
  };
}

describe("load update lock protocol", () => {
  it("locks old/new Drivers before Order and Load, then authoritatively re-reads", async () => {
    const findFirst = vi.fn()
      .mockResolvedValueOnce({ driverId: "driver_old", orderId: "order_1" })
      .mockResolvedValueOnce(load("driver_old"));
    const queryRaw = vi.fn<(query: unknown) => Promise<unknown[]>>(async () => []);

    await expect(lockAndReadLoadUpdateTx({
      tx: { load: { findFirst }, $queryRaw: queryRaw } as never,
      orgId: "org_1",
      loadId: "load_1",
      requestedDriverId: "driver_new",
      driverCleared: false,
    })).resolves.toMatchObject({ kind: "ok" });

    expect(sqlText(queryRaw.mock.calls[0][0])).toContain('FROM public."Driver"');
    expect(sqlText(queryRaw.mock.calls[1][0])).toContain('FROM "Order"');
    expect(sqlText(queryRaw.mock.calls[2][0])).toContain('FROM "Load"');
    expect(findFirst).toHaveBeenCalledTimes(2);
  });

  it("aborts instead of taking a newly observed Driver lock after Load", async () => {
    const findFirst = vi.fn()
      .mockResolvedValueOnce({ driverId: "driver_old", orderId: "order_1" })
      .mockResolvedValueOnce(load("concurrent_driver"));
    const queryRaw = vi.fn<(query: unknown) => Promise<unknown[]>>(async () => []);

    await expect(lockAndReadLoadUpdateTx({
      tx: { load: { findFirst }, $queryRaw: queryRaw } as never,
      orgId: "org_1",
      loadId: "load_1",
      driverCleared: false,
    })).resolves.toEqual({ kind: "assignment-changed" });

    expect(queryRaw).toHaveBeenCalledTimes(3);
  });
});
