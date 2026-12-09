import { describe, expect, it } from "vitest";
import { assignedDriversLabel, defectsBadge, docsAttentionBadge, unitDescription, unitHref, unitStatusBadge } from "./view";

describe("fleet view projections (C-63: human labels only)", () => {
  it("describes a unit from whatever it knows", () => {
    expect(unitDescription({ year: 2019, make: "Peterbilt", model: "389" })).toBe("2019 Peterbilt 389");
    expect(unitDescription({ year: null, make: "Cottrell", model: null })).toBe("Cottrell");
    expect(unitDescription({ year: null, make: null, model: null })).toBe("—");
  });
  it("status and tombstone are separate: status badge never says Archived", () => {
    expect(unitStatusBadge("Active")).toEqual({ variant: "success", label: "Active" });
    expect(unitStatusBadge("OutOfService")).toEqual({ variant: "error", label: "Out of service" });
    expect(unitStatusBadge("Weird").variant).toBe("neutral");
  });
  it("documents: expired beats due beats current", () => {
    expect(docsAttentionBadge({ expired: 1, due: 3 }).label).toBe("1 expired");
    expect(docsAttentionBadge({ expired: 0, due: 2 })).toEqual({ variant: "warning", label: "2 due" });
    expect(docsAttentionBadge({ expired: 0, due: 0 })).toEqual({ variant: "neutral", label: "No expiry alerts" });
  });
  it("defects and drivers", () => {
    expect(defectsBadge(0).label).toBe("None");
    expect(defectsBadge(2)).toEqual({ variant: "warning", label: "2 open" });
    expect(assignedDriversLabel([])).toBe("Unassigned");
    expect(assignedDriversLabel([{ name: "A" }, { name: "B" }])).toBe("A, B");
  });
  it("builds the unit page href with an encoded id", () => {
    expect(unitHref("truck", "abc/1")).toBe("/fleet/truck/abc%2F1");
  });
});
