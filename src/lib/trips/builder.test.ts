import { describe, expect, it } from "vitest";
import { reviewedScenarioFailure } from "./builder";
import { TripScenarioPlanError } from "./scenario-plan";
import { TripScenarioSourceError } from "./scenario-server";

describe("Trip builder scenario failure boundary", () => {
  it("maps only typed scenario drift to a refreshable write refusal", () => {
    expect(reviewedScenarioFailure(
      new TripScenarioSourceError("selected_load_invalid", "changed")
    )).toMatchObject({ ok: false, code: "driver_day_changed" });
    expect(reviewedScenarioFailure(
      new TripScenarioPlanError("invalid_plan", "changed")
    )).toMatchObject({ ok: false, code: "driver_day_changed" });
  });

  it("does not disguise infrastructure or programming failures as stale data", () => {
    expect(reviewedScenarioFailure(new Error("database unavailable"))).toBeNull();
    expect(reviewedScenarioFailure("unexpected throw shape")).toBeNull();
  });
});
