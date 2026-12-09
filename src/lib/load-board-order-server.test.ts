import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
import {
  assertContiguousBoardPositionPlan,
  assertExpectedBoardCellMembership,
  BoardPositionScopeError,
  BoardPositionStaleError,
  lockBoardMoveRows,
  writeBoardPositions,
} from "./load-board-order-server";

describe("assertContiguousBoardPositionPlan", () => {
  const expected = [
    { id: "a", position: 1, driverId: "driver-a", pickupDay: "2026-08-12" },
    { id: "b", position: 2, driverId: "driver-a", pickupDay: "2026-08-12" },
    { id: "c", position: 1, driverId: "driver-b", pickupDay: "2026-08-13" },
  ];
  const target = { id: "b", driverId: "driver-b", pickupDay: "2026-08-13" };

  it("accepts complete contiguous source and target cell permutations", () => {
    expect(() => assertContiguousBoardPositionPlan(
      [{ id: "a", position: 1 }, { id: "c", position: 1 }, { id: "b", position: 2 }],
      expected,
      target
    )).not.toThrow();
  });

  it.each([
    { positions: [{ id: "a", position: 1 }, { id: "c", position: 1 }, { id: "b", position: 1 }] },
    { positions: [{ id: "a", position: 1 }, { id: "c", position: 1 }, { id: "b", position: 3 }] },
    { positions: [{ id: "a", position: 1 }, { id: "c", position: 1 }] },
  ])("rejects duplicate, gapped, or incomplete client ordering", ({ positions }) => {
    expect(() => assertContiguousBoardPositionPlan(positions, expected, target))
      .toThrow(BoardPositionStaleError);
  });

  it("rejects assigning a persisted position while clearing the active card's day", () => {
    expect(() => assertContiguousBoardPositionPlan(
      [{ id: "a", position: 1 }, { id: "b", position: 1 }],
      expected.slice(0, 2),
      { id: "b", pickupDay: null }
    )).toThrow(BoardPositionStaleError);
  });
});

function fakeTx(foundIds: string[]) {
  return {
    load: {
      findMany: vi.fn(async () => foundIds.map((id) => ({ id }))),
      updateMany: vi.fn(async () => ({ count: 1 })),
    },
  };
}

describe("writeBoardPositions", () => {
  it("persists every position with an explicit org scope", async () => {
    const tx = fakeTx(["a", "b"]);
    await writeBoardPositions(tx as never, "org-1", [
      { id: "b", position: 2 },
      { id: "a", position: 1 },
    ]);
    expect(tx.load.updateMany).toHaveBeenNthCalledWith(1, {
      where: { id: "a", orgId: "org-1" },
      data: { boardPosition: 1 },
    });
    expect(tx.load.updateMany).toHaveBeenNthCalledWith(2, {
      where: { id: "b", orgId: "org-1" },
      data: { boardPosition: 2 },
    });
  });

  it("rejects a missing/cross-org id before any position write", async () => {
    const tx = fakeTx(["a"]);
    await expect(writeBoardPositions(tx as never, "org-1", [
      { id: "a", position: 1 },
      { id: "other-org", position: 2 },
    ])).rejects.toBeInstanceOf(BoardPositionScopeError);
    expect(tx.load.updateMany).not.toHaveBeenCalled();
  });
});

describe("assertExpectedBoardCellMembership", () => {
  const cells = [{ driverId: "driver-a", pickupDay: "2026-08-12" }];
  const row = (id: string, driverId = "driver-a", day = "2026-08-12") => ({
    id,
    orderId: null,
    boardPosition: 1,
    driverId,
    pickupDate: new Date(`${day}T00:00:00.000Z`),
  });

  it("accepts an exact complete cell snapshot", () => {
    expect(() => assertExpectedBoardCellMembership(
      [row("a"), { ...row("b"), boardPosition: 2 }],
      [
        { id: "a", position: 1, driverId: "driver-a", pickupDay: "2026-08-12" },
        { id: "b", position: 2, driverId: "driver-a", pickupDay: "2026-08-12" },
      ],
      cells
    )).not.toThrow();
  });

  it("rejects a card another session inserted into the target cell", () => {
    expect(() => assertExpectedBoardCellMembership(
      [row("a"), { ...row("concurrent"), boardPosition: 2 }],
      [{ id: "a", position: 1, driverId: "driver-a", pickupDay: "2026-08-12" }],
      cells
    )).toThrow(BoardPositionStaleError);
  });

  it("ignores rows outside the locked source and target cells", () => {
    expect(() => assertExpectedBoardCellMembership(
      [row("a"), row("other-day", "driver-a", "2026-08-13")],
      [{ id: "a", position: 1, driverId: "driver-a", pickupDay: "2026-08-12" }],
      cells
    )).not.toThrow();
  });
});

describe("lockBoardMoveRows", () => {
  const row = {
    id: "a",
    orderId: "order-a",
    boardPosition: 1,
    driverId: "driver-a",
    pickupDate: new Date("2026-08-12T00:00:00.000Z"),
  };
  const expected = [{
    id: "a",
    position: 1,
    driverId: "driver-a",
    pickupDay: "2026-08-12",
  }];

  function sqlText(value: unknown): string {
    if (value && typeof value === "object" && "strings" in value) {
      return ((value as { strings: readonly string[] }).strings).join("?");
    }
    return String(value);
  }

  it("takes Driver/Order/Load row locks before the advisory cell lock and re-reads membership", async () => {
    const lockEvents: string[] = [];
    const findMany = vi.fn()
      .mockResolvedValueOnce([row])
      .mockResolvedValueOnce([{ id: "a", orderId: "order-a", driverId: "driver-a" }])
      .mockResolvedValueOnce([row])
      .mockResolvedValueOnce([row]);
    const queryRaw = vi.fn<(query: unknown) => Promise<unknown[]>>(async (query) => {
      lockEvents.push(sqlText(query));
      return [];
    });
    const executeRaw = vi.fn(async (
      _strings: TemplateStringsArray,
      key: unknown
    ) => {
      lockEvents.push(`advisory:${String(key)}`);
      return 1;
    });
    const tx = { load: { findMany }, $queryRaw: queryRaw, $executeRaw: executeRaw };

    await expect(lockBoardMoveRows(tx as never, "org-1", expected, {
      id: "a",
      driverId: "driver-a",
      pickupDay: "2026-08-12",
    })).resolves.toEqual([row]);

    expect(lockEvents[0]).toContain('FROM public."Driver"');
    expect(lockEvents[1]).toContain('FROM "Order"');
    expect(lockEvents[2]).toContain('FROM "Load"');
    expect(lockEvents[3]).toBe(
      "advisory:dispatch-board:org-1:driver-a|2026-08-12"
    );
    expect(findMany).toHaveBeenCalledTimes(4);
  });

  it("409s when membership changes between discovery and the post-lock re-read", async () => {
    const findMany = vi.fn()
      .mockResolvedValueOnce([row])
      .mockResolvedValueOnce([{ id: "a", orderId: "order-a", driverId: "driver-a" }])
      .mockResolvedValueOnce([
        row,
        { ...row, id: "concurrent", orderId: "order-b", boardPosition: 2 },
      ]);
    const tx = {
      load: { findMany },
      $queryRaw: vi.fn(async () => []),
      $executeRaw: vi.fn(async () => 1),
    };

    await expect(lockBoardMoveRows(tx as never, "org-1", expected, {
      id: "a",
      driverId: "driver-a",
      pickupDay: "2026-08-12",
    })).rejects.toBeInstanceOf(BoardPositionStaleError);
    expect(findMany).toHaveBeenCalledTimes(3);
  });

  it("409s when a load changes Order while waiting for its row lock", async () => {
    const findMany = vi.fn()
      .mockResolvedValueOnce([row])
      .mockResolvedValueOnce([{ id: "a", orderId: "order-a", driverId: "driver-a" }])
      .mockResolvedValueOnce([row])
      .mockResolvedValueOnce([{ ...row, orderId: "order-concurrent" }]);
    const tx = {
      load: { findMany },
      $queryRaw: vi.fn(async () => []),
      $executeRaw: vi.fn(async () => 1),
    };

    await expect(lockBoardMoveRows(tx as never, "org-1", expected, {
      id: "a",
      driverId: "driver-a",
      pickupDay: "2026-08-12",
    })).rejects.toBeInstanceOf(BoardPositionStaleError);
    expect(findMany).toHaveBeenCalledTimes(4);
  });
});
