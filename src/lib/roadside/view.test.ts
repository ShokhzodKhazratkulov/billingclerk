import { describe, expect, it } from "vitest";
import { ROADSIDE_STATUSES } from "./vocabulary";
import {
  ROADSIDE_STATUS_BADGE,
  driverLabel,
  fineLabel,
  inspectionDateLabel,
  levelLabel,
  locationLabel,
  statusBadge,
  unitLabel,
} from "./view";

/**
 * §8.12 — the row projection. Falsified by returning `inspection.driverId`
 * from driverLabel (the "never a cuid" case goes red, C-63).
 */
describe("roadside view projection", () => {
  it("formats the stored rollup with formatUSD — 51250 -> $512.50, 0 -> $0.00", () => {
    expect(fineLabel({ totalFineCents: 51250 })).toBe("$512.50");
    expect(fineLabel({ totalFineCents: 0 })).toBe("$0.00");
  });

  it("the badge variant map covers EVERY status", () => {
    for (const status of ROADSIDE_STATUSES) {
      expect(ROADSIDE_STATUS_BADGE[status]).toBeTruthy();
      expect(statusBadge(status).label).toBeTruthy();
    }
    expect(statusBadge("CorrectionCertified")).toEqual({ variant: "success", label: "Correction certified" });
    expect(statusBadge("Garbage")).toEqual({ variant: "neutral", label: "Garbage" });
  });

  it("subject labels prefer the human identifier and NEVER emit a cuid (C-63)", () => {
    const driver = { id: "cmf0driverxyz", name: "Test Driver" };
    const coDriver = { id: "cmf0codriverxyz", name: "Second Driver" };
    expect(driverLabel({ driver, coDriver: null })).toBe("Test Driver");
    expect(driverLabel({ driver, coDriver })).toBe("Test Driver / Second Driver");
    expect(driverLabel({ driver, coDriver })).not.toContain("cmf0");
    expect(driverLabel({ driver: null, coDriver: null })).toBe("—");
    expect(unitLabel({ truck: { id: "cmf0truck", unitNumber: "T-101" }, trailer: { id: "cmf0trl", unitNumber: "TR-9" } })).toBe("T-101 + TR-9");
    expect(unitLabel({ truck: null, trailer: { id: "cmf0trl", unitNumber: "TR-9" } })).toBe("TR-9");
    expect(unitLabel({ truck: null, trailer: null })).toBe("—");
  });

  it("location, level and date labels", () => {
    expect(locationLabel({ city: "Amarillo", state: "TX" })).toBe("Amarillo, TX");
    expect(locationLabel({ city: null, state: "TX" })).toBe("TX");
    expect(locationLabel({ city: null, state: null })).toBe("—");
    expect(levelLabel(5)).toBe("Level 5 · Vehicle-only");
    expect(levelLabel(42)).toBe("Level 42");
    expect(inspectionDateLabel({ inspectionDate: "2026-08-30T00:00:00.000Z", inspectionTime: "14:35" })).toBe("8/30/2026 14:35");
    expect(inspectionDateLabel({ inspectionDate: "2026-08-30T00:00:00.000Z", inspectionTime: null })).toBe("8/30/2026");
  });
});
