import { describe, it, expect } from "vitest";
import {
  canCreateFleetAsset,
  ensureSelectedOption,
  equipmentPatchValue,
  filterTrailers,
  filterTrucks,
  fleetEmptyMessage,
  trailerOptionLabel,
  truckOptionLabel,
  MAX_FLEET_OPTIONS,
  EQUIPMENT_CLEAR,
  type FleetTrailer,
  type FleetTruck,
} from "./fleet-selection";

const truck = (over: Partial<FleetTruck> = {}): FleetTruck => ({
  id: "t1",
  unitNumber: "101",
  vin: null,
  make: null,
  model: null,
  year: null,
  status: "Active",
  ...over,
});

const trailer = (over: Partial<FleetTrailer> = {}): FleetTrailer => ({
  id: "r1",
  unitNumber: "T-4",
  vin: null,
  trailerType: "CarHauler",
  nominalVehicleCapacity: 7,
  enclosed: false,
  inoperableCapable: false,
  status: "Active",
  ...over,
});

describe("equipmentPatchValue", () => {
  // The whole point of the sentinel: antd's allowClear hands back `undefined`,
  // and a null/undefined on the wire is DROPPED by the route's null filter, so
  // the unassign would 200 without unassigning.
  it("maps a cleared select to the clear sentinel, never to null", () => {
    expect(equipmentPatchValue(undefined)).toBe(EQUIPMENT_CLEAR);
    expect(equipmentPatchValue(null)).toBe(EQUIPMENT_CLEAR);
    expect(equipmentPatchValue("")).toBe(EQUIPMENT_CLEAR);
  });

  it("passes a real id through untouched", () => {
    expect(equipmentPatchValue("truck_abc")).toBe("truck_abc");
  });
});

describe("filterTrucks / filterTrailers", () => {
  it("matches unit number case-insensitively", () => {
    const list = [truck({ id: "a", unitNumber: "101" }), truck({ id: "b", unitNumber: "T-9" })];
    expect(filterTrucks(list, "t-").map((t) => t.id)).toEqual(["b"]);
  });

  it("matches VIN too", () => {
    const list = [truck({ id: "a", vin: "1FUJGLD" }), truck({ id: "b", unitNumber: "9" })];
    expect(filterTrucks(list, "fujg").map((t) => t.id)).toEqual(["a"]);
  });

  it("a null VIN never throws and simply does not match", () => {
    expect(filterTrucks([truck({ vin: null })], "zzz")).toEqual([]);
  });

  it("returns everything (capped) for an empty query", () => {
    const many = Array.from({ length: MAX_FLEET_OPTIONS + 5 }, (_, i) =>
      truck({ id: `t${i}`, unitNumber: `${i}` })
    );
    expect(filterTrucks(many, "   ")).toHaveLength(MAX_FLEET_OPTIONS);
  });

  it("filters trailers on the same two identifiers", () => {
    const list = [trailer({ id: "a", unitNumber: "T-4" }), trailer({ id: "b", unitNumber: "T-5" })];
    expect(filterTrailers(list, "T-5").map((t) => t.id)).toEqual(["b"]);
  });
});

describe("option labels", () => {
  it("leads with the unit number and drops empty detail", () => {
    expect(truckOptionLabel(truck())).toBe("101");
    expect(truckOptionLabel(truck({ year: 2021, make: "Freightliner", model: "Cascadia" }))).toBe(
      "101 · 2021 Freightliner Cascadia"
    );
  });

  it("flags an out-of-service truck in the label", () => {
    expect(truckOptionLabel(truck({ status: "OutOfService" }))).toContain("out of service");
  });

  // P-1 is the reason capacity is on screen: it is the number the capacity gate
  // trusts and the one moment a wrong value is likely to be noticed.
  it("spells out trailer capacity, pluralized", () => {
    expect(trailerOptionLabel(trailer())).toBe("T-4 · CarHauler · 7 cars");
    expect(trailerOptionLabel(trailer({ nominalVehicleCapacity: 1 }))).toBe("T-4 · CarHauler · 1 car");
  });

  it("marks an enclosed trailer", () => {
    expect(trailerOptionLabel(trailer({ enclosed: true }))).toContain("enclosed");
  });
});

describe("ensureSelectedOption", () => {
  // A retired trailer stays assigned to the loads it ran — GET /api/fleet omits
  // it, so without this the drawer would render a raw cuid.
  it("prepends the current assignment when the live list omits it", () => {
    const out = ensureSelectedOption([{ value: "r2", label: "T-5" }], "r1", "T-4");
    expect(out[0]).toEqual({ value: "r1", label: "T-4" });
    expect(out).toHaveLength(2);
  });

  it("falls back to the id when no label is known", () => {
    expect(ensureSelectedOption([], "r1", null)[0]).toEqual({ value: "r1", label: "r1" });
  });

  it("does not duplicate an assignment already present", () => {
    const opts = [{ value: "r1", label: "T-4" }];
    expect(ensureSelectedOption(opts, "r1", "T-4")).toHaveLength(1);
  });

  it("is a no-op when nothing is assigned", () => {
    const opts = [{ value: "r1", label: "T-4" }];
    expect(ensureSelectedOption(opts, null, null)).toBe(opts);
  });
});

describe("fleetEmptyMessage", () => {
  // Production had ZERO trailers at the census, so "none exist" is the common
  // first run — an operator shown a bare "no results" would not know to create one.
  it("distinguishes an empty fleet from an empty search", () => {
    expect(fleetEmptyMessage("trailer", 0, "")).toBe("No trailers yet — add the first one.");
    expect(fleetEmptyMessage("trailer", 3, "T-9")).toBe('No trailer matches "T-9".');
    expect(fleetEmptyMessage("truck", 3, "")).toBe("No trucks available.");
  });
});

describe("canCreateFleetAsset", () => {
  // MIRRORS requireRole(["admin","dispatcher"]) on POST /api/fleet, plus the
  // owner bypass. It must never grant more than the server does (C-2).
  it("grants exactly the roles the endpoint accepts", () => {
    expect(canCreateFleetAsset("owner")).toBe(true);
    expect(canCreateFleetAsset("admin")).toBe(true);
    expect(canCreateFleetAsset("dispatcher")).toBe(true);
  });

  it("denies every other role, including an unknown or absent one", () => {
    expect(canCreateFleetAsset("accountant")).toBe(false);
    expect(canCreateFleetAsset("driver")).toBe(false);
    expect(canCreateFleetAsset("readonly")).toBe(false);
    expect(canCreateFleetAsset(undefined)).toBe(false);
  });
});
