import { describe, expect, it } from "vitest";
import { loadUpdateSchema } from "./validation";

describe("loadUpdateSchema board position batch", () => {
  it("accepts a positive-integer position batch", () => {
    expect(loadUpdateSchema.safeParse({
      id: "load-a",
      boardPositions: [
        { id: "load-a", position: 1 },
        { id: "load-b", position: 2 },
      ],
      expectedBoardState: [
        { id: "load-a", position: 2, driverId: "driver-a", pickupDay: "2026-08-12" },
        { id: "load-b", position: null, driverId: null, pickupDay: null },
      ],
    }).success).toBe(true);
  });

  it.each([
    [[{ id: "load-b", position: 1 }]],
    [[{ id: "load-a", position: 0 }]],
    [[{ id: "load-a", position: 1.5 }]],
    [[{ id: "load-a", position: 1 }, { id: "load-a", position: 2 }]],
    [Array.from({ length: 101 }, (_, index) => ({ id: `load-${index}`, position: index + 1 }))],
  ])("rejects an invalid position batch", (boardPositions) => {
    const expectedBoardState = boardPositions.map((row) => ({
      id: row.id,
      position: null,
      driverId: null,
      pickupDay: null,
    }));
    expect(loadUpdateSchema.safeParse({ id: "load-a", boardPositions, expectedBoardState }).success).toBe(false);
  });

  it("rejects a board move without an exact expected snapshot", () => {
    const boardPositions = [{ id: "load-a", position: 1 }];
    expect(loadUpdateSchema.safeParse({ id: "load-a", boardPositions }).success).toBe(false);
    expect(loadUpdateSchema.safeParse({
      id: "load-a",
      boardPositions,
      expectedBoardState: [{ id: "load-b", position: null, driverId: null, pickupDay: null }],
    }).success).toBe(false);
  });

  it("rejects combining a board command with an unrelated edit", () => {
    expect(loadUpdateSchema.safeParse({
      id: "load-a",
      status: "Delivered",
      boardPositions: [{ id: "load-a", position: 1 }],
      expectedBoardState: [
        { id: "load-a", position: null, driverId: null, pickupDay: null },
      ],
    }).success).toBe(false);
  });
});
