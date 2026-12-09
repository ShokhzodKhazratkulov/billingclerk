import { describe, expect, it } from "vitest";
import { tripScenarioPreviewKey, tripScenarioRouteKey } from "./trip-keys";

describe("Trip scenario cache ownership", () => {
  it("uses a dedicated key so committed Trip invalidation cannot leave a stale sandbox", () => {
    expect(tripScenarioPreviewKey).toEqual(["trips", "scenario-preview"]);
    expect(tripScenarioRouteKey).toEqual(["trips", "scenario-route"]);
  });
});
