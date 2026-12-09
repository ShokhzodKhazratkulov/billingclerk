import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { lockDriversThenOrderLoadTx, lockLoadDriverRowsTx } from "./load-update-guard";

function sqlText(value: unknown): string {
  if (value && typeof value === "object" && "strings" in value) {
    return (value as { strings: readonly string[] }).strings.join("?");
  }
  return String(value);
}

function sqlValues(value: unknown): unknown[] {
  if (!value || typeof value !== "object" || !("values" in value)) {
    throw new Error("Expected a Prisma SQL object with values");
  }
  const { values } = value;
  if (!Array.isArray(values)) throw new Error("Expected Prisma SQL values to be an array");
  return values;
}

describe("Driver -> Order -> Load lock protocol", () => {
  it("deduplicates and sorts every Driver before later entity locks", async () => {
    const queryRaw = vi.fn<(query: unknown) => Promise<unknown[]>>(async () => []);
    await lockDriversThenOrderLoadTx(
      { $queryRaw: queryRaw } as never,
      "org_1",
      ["driver_z", null, "driver_a", "driver_z"],
      "load_1",
      "order_1"
    );

    expect(sqlText(queryRaw.mock.calls[0][0])).toContain('FROM public."Driver"');
    expect(sqlText(queryRaw.mock.calls[1][0])).toContain('FROM "Order"');
    expect(sqlText(queryRaw.mock.calls[2][0])).toContain('FROM "Load"');
    expect(sqlValues(queryRaw.mock.calls[0][0])).toEqual([
      "org_1",
      "driver_a",
      "driver_z",
    ]);
  });

  it("takes no Driver SQL lock when a load remains unassigned", async () => {
    const queryRaw = vi.fn<(query: unknown) => Promise<unknown[]>>(async () => []);
    await expect(lockLoadDriverRowsTx(
      { $queryRaw: queryRaw } as never,
      "org_1",
      [null, undefined]
    )).resolves.toEqual([]);
    expect(queryRaw).not.toHaveBeenCalled();
  });
});
