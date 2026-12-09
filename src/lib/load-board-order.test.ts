import { describe, expect, it } from "vitest";
import { dayNumberUTC } from "./date-utils";
import { boardOrderCandidates, planBoardMove, sortBoardCellLoads, type BoardOrderLoad } from "./load-board-order";

const load = (id: string, overrides: Partial<BoardOrderLoad> = {}): BoardOrderLoad => ({
  id,
  driverId: "driver-1",
  pickupDate: "2026-07-15T00:00:00.000Z",
  boardPosition: null,
  createdAt: `2026-07-15T0${id.charCodeAt(0) % 9}:00:00.000Z`,
  ...overrides,
});

describe("week-board ordering", () => {
  it("sorts explicit positions first and appends nulls by createdAt", () => {
    const rows = [
      load("newer", { createdAt: "2026-07-15T12:00:00Z" }),
      load("two", { boardPosition: 2 }),
      load("older", { createdAt: "2026-07-15T10:00:00Z" }),
      load("one", { boardPosition: 1 }),
    ];
    expect(sortBoardCellLoads(rows).map((row) => row.id)).toEqual(["one", "two", "older", "newer"]);
  });

  it("renumbers a same-cell reorder contiguously", () => {
    const rows = [load("a", { boardPosition: 1 }), load("b", { boardPosition: 2 }), load("c", { boardPosition: 3 })];
    expect(planBoardMove(rows, "c", {
      lane: "driver-1",
      day: "2026-07-15",
      beforeId: "a",
    })?.boardPositions).toEqual([
      { id: "c", position: 1 },
      { id: "a", position: 2 },
      { id: "b", position: 3 },
    ]);
  });

  it("renumbers the source and inserts at the aimed position in a target cell", () => {
    const rows = [
      load("a", { boardPosition: 1 }),
      load("b", { boardPosition: 2 }),
      load("target", { driverId: "driver-2", boardPosition: 1 }),
    ];
    const plan = planBoardMove(rows, "a", { lane: "driver-2", day: "2026-07-15", beforeId: "target" });
    expect(plan).toMatchObject({ id: "a", driverId: "driver-2" });
    expect(plan?.boardPositions).toEqual([
      { id: "b", position: 1 },
      { id: "a", position: 1 },
      { id: "target", position: 2 },
    ]);
    expect(plan?.expectedBoardState).toEqual([
      { id: "a", position: 1, driverId: "driver-1", pickupDay: "2026-07-15" },
      { id: "b", position: 2, driverId: "driver-1", pickupDay: "2026-07-15" },
      { id: "target", position: 1, driverId: "driver-2", pickupDay: "2026-07-15" },
    ]);
  });

  it("inserts after the aimed card in a different cell when the pointer crosses its midpoint", () => {
    const rows = [
      load("active", { boardPosition: 1 }),
      load("one", { driverId: "driver-2", boardPosition: 1 }),
      load("two", { driverId: "driver-2", boardPosition: 2 }),
    ];
    expect(planBoardMove(rows, "active", {
      lane: "driver-2",
      day: "2026-07-15",
      beforeId: "one",
      after: true,
    })?.boardPositions).toEqual([
      { id: "one", position: 1 },
      { id: "active", position: 2 },
      { id: "two", position: 3 },
    ]);
  });

  it("schedules an undated rail load and appends after hidden target siblings", () => {
    const rows = [
      load("undated", { driverId: null, pickupDate: null }),
      load("visible", { boardPosition: 1 }),
      load("hidden-by-filter", { boardPosition: 2 }),
    ];
    expect(boardOrderCandidates(rows, dayNumberUTC(new Date("2026-07-13T00:00:00Z")))).toHaveLength(3);
    expect(planBoardMove(rows, "undated", { lane: "driver-1", day: "2026-07-15" }))
      .toMatchObject({
        id: "undated",
        driverId: "driver-1",
        pickupDate: "2026-07-15",
        boardPositions: [
          { id: "visible", position: 1 },
          { id: "hidden-by-filter", position: 2 },
          { id: "undated", position: 3 },
        ],
      });
  });
});
