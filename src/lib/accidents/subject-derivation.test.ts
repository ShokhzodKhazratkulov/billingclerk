import { describe, expect, it } from "vitest";
import {
  deriveSubjectsFromLoad,
  deriveSubjectsFromTrip,
  initialSubjectProvenance,
  markSubjectManual,
  type AccidentSubjectValues,
} from "./subject-derivation";

const blank: AccidentSubjectValues = {
  driverId: null,
  truckId: null,
  trailerId: null,
  tripId: null,
  loadId: null,
};

describe("accident subject derivation", () => {
  it("replaces Load A inferred subjects when the operator selects Load B", () => {
    const initial = initialSubjectProvenance(blank, "blank");
    const a = deriveSubjectsFromLoad(blank, initial, "load-a", {
      driverId: "driver-a",
      truckId: "truck-a",
      trailerId: "trailer-a",
      tripId: "trip-a",
    });
    const b = deriveSubjectsFromLoad(a.values, a.provenance, "load-b", {
      driverId: "driver-b",
      truckId: "truck-b",
      trailerId: "trailer-b",
      tripId: "trip-b",
    });

    expect(b.values).toEqual({
      driverId: "driver-b",
      truckId: "truck-b",
      trailerId: "trailer-b",
      tripId: "trip-b",
      loadId: "load-b",
    });
  });

  it("replaces Trip A inferred subjects when the operator selects Trip B", () => {
    const initial = initialSubjectProvenance(blank, "blank");
    const a = deriveSubjectsFromTrip(blank, initial, "trip-a", {
      driverId: "driver-a",
      truckId: "truck-a",
      trailerId: "trailer-a",
    });
    const b = deriveSubjectsFromTrip(a.values, a.provenance, "trip-b", {
      driverId: "driver-b",
      truckId: "truck-b",
      trailerId: "trailer-b",
    });

    expect(b.values).toEqual({
      driverId: "driver-b",
      truckId: "truck-b",
      trailerId: "trailer-b",
      tripId: "trip-b",
      loadId: null,
    });
  });

  it("preserves explicit subject and bobtail overrides across source changes", () => {
    const initial = initialSubjectProvenance(blank, "blank");
    const a = deriveSubjectsFromLoad(blank, initial, "load-a", {
      driverId: "driver-a",
      truckId: "truck-a",
      trailerId: "trailer-a",
      tripId: "trip-a",
    });
    const provenance = markSubjectManual(
      markSubjectManual(a.provenance, "driverId"),
      "trailerId"
    );
    const overridden = {
      ...a.values,
      driverId: "driver-manual",
      trailerId: null,
    };
    const b = deriveSubjectsFromLoad(overridden, provenance, "load-b", {
      driverId: "driver-b",
      truckId: "truck-b",
      trailerId: "trailer-b",
      tripId: "trip-b",
    });

    expect(b.values.driverId).toBe("driver-manual");
    expect(b.values.trailerId).toBeNull();
    expect(b.values.truckId).toBe("truck-b");
    expect(b.values.tripId).toBe("trip-b");
  });

  it("preserves a manually selected trip and its inferred subjects on load change", () => {
    const initial = initialSubjectProvenance(blank, "blank");
    const trip = deriveSubjectsFromTrip(blank, initial, "trip-a", {
      driverId: "driver-a",
      truckId: "truck-a",
      trailerId: "trailer-a",
    });
    const load = deriveSubjectsFromLoad(trip.values, trip.provenance, "load-b", {
      driverId: "driver-b",
      truckId: "truck-b",
      trailerId: "trailer-b",
      tripId: "trip-b",
    });

    expect(load.values).toEqual({ ...trip.values, loadId: "load-b" });
  });
});
