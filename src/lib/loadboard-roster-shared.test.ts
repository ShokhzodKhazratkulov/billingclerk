import { describe, expect, it } from "vitest";
import { buildLoadboardLanes, LOADBOARD_UNASSIGNED } from "./loadboard-roster-shared";

const drivers = [
  { id: "b", name: "Zara", status: "Active", type: "Company Driver" },
  { id: "a", name: "Alex", status: "Active", type: "Owner Operator" },
  { id: "c", name: "Retired", status: "Inactive", type: "Company Driver" },
];

describe("buildLoadboardLanes", () => {
  it("defaults to every active driver and sorts names alphabetically", () => {
    const lanes = buildLoadboardLanes(drivers, [], null);
    expect(lanes.map((lane) => lane.key)).toEqual(["a", "b", LOADBOARD_UNASSIGNED]);
    expect(lanes.slice(0, -1).every((lane) => lane.quickAddDriver)).toBe(true);
  });

  it("keeps a hidden driver lane while it holds a load in the visible week", () => {
    const lanes = buildLoadboardLanes(drivers, [{ driverId: "b" }], ["a"]);
    const hidden = lanes.find((lane) => lane.key === "b");
    expect(hidden).toMatchObject({ name: "Zara", quickAddDriver: false });
  });

  it("keeps inactive freight visible and pins Unassigned last", () => {
    const lanes = buildLoadboardLanes(drivers, [{ driverId: "c" }, { driverId: null }], []);
    expect(lanes.find((lane) => lane.key === "c")?.inactive).toBe(true);
    expect(lanes.at(-1)?.key).toBe(LOADBOARD_UNASSIGNED);
  });
});

