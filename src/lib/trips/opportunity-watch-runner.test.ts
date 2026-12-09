import { describe, expect, it, vi } from "vitest";
import { TripRoutePlanError } from "./route-plan-server";
import { runClaimedTripOpportunityWatch } from "./opportunity-watch-runner";

const now = new Date("2026-08-23T12:00:00.000Z");
const watch = {
  orgId: "org-a",
  id: "watch-1",
  tripId: "trip-1",
  version: 2,
  cadenceMinutes: 60,
  maxIncrementalDistanceMeters: 200_000,
  minGrossPerIncrementalMileCents: 200,
  minConfirmedGrossCents: null,
  minDeadheadReductionMeters: null,
  maxAlertsPerRun: 3,
  alertTtlMinutes: 1_440,
};
const runInput = {
  orgId: "org-a",
  watchId: "watch-1",
  tripId: "trip-1",
  expectedVersion: 2,
  leaseOwner: "worker-1",
  now,
};

function dependencies(state: string = "ready") {
  const readSnapshot = vi.fn().mockResolvedValue({
    watch,
    source: state === "ready" ? { tripId: "trip-1" } : null,
    state,
  });
  return {
    readSnapshot,
    prepare: vi.fn().mockReturnValue({
      source: { tripId: "trip-1" },
      preparation: {},
      shortlisted: [{}],
      providerRequestCount: 3,
    }),
    budgetConfigured: vi.fn().mockReturnValue(true),
    checkBudget: vi.fn().mockResolvedValue({ ok: true }),
    mapboxConfigured: vi.fn().mockReturnValue(true),
    calculate: vi.fn().mockResolvedValue({
      status: "ready",
      provider: "mapbox",
      opportunities: [],
    }),
    persist: vi.fn().mockResolvedValue({ resultCode: "alerted", alertCount: 1 }),
    settle: vi.fn().mockResolvedValue(true),
    disable: vi.fn().mockResolvedValue(true),
  };
}

describe("claimed Trip opportunity watch runner", () => {
  it.each([
    ["feature_disabled", "feature_disabled"],
    ["config_invalid", "config_invalid"],
    ["trip_unavailable", "trip_unavailable"],
  ])("fails closed before Mapbox for %s", async (state, code) => {
    const deps = dependencies(state);
    const result = await runClaimedTripOpportunityWatch(
      runInput,
      deps as never
    );
    expect(result).toMatchObject({ resultCode: code, providerRequestCount: 0 });
    expect(deps.prepare).not.toHaveBeenCalled();
    expect(deps.checkBudget).not.toHaveBeenCalled();
    expect(deps.calculate).not.toHaveBeenCalled();
  });

  it("auto-disables an enabled watch after the Trip leaves Planning", async () => {
    const deps = dependencies("trip_not_planning");
    const result = await runClaimedTripOpportunityWatch(runInput, deps as never);
    expect(deps.disable).toHaveBeenCalledWith(
      expect.anything(),
      "worker-1",
      now
    );
    expect(deps.settle).not.toHaveBeenCalled();
    expect(deps.calculate).not.toHaveBeenCalled();
    expect(result).toMatchObject({ resultCode: "trip_unavailable", settled: true });
  });

  it("does not consume budget or call Mapbox when no candidate needs routing", async () => {
    const deps = dependencies();
    deps.prepare.mockReturnValueOnce({
      source: {},
      preparation: {},
      shortlisted: [],
      providerRequestCount: 0,
    });
    const result = await runClaimedTripOpportunityWatch(runInput, deps as never);
    expect(result).toMatchObject({ resultCode: "no_match", providerRequestCount: 0 });
    expect(deps.checkBudget).not.toHaveBeenCalled();
    expect(deps.calculate).not.toHaveBeenCalled();
  });

  it("does not consume rate units or call the provider when Mapbox is unconfigured", async () => {
    const deps = dependencies();
    deps.mapboxConfigured.mockReturnValueOnce(false);
    const result = await runClaimedTripOpportunityWatch(runInput, deps as never);
    expect(result).toMatchObject({
      resultCode: "provider_unavailable",
      providerRequestCount: 0,
    });
    expect(deps.checkBudget).not.toHaveBeenCalled();
    expect(deps.calculate).not.toHaveBeenCalled();
  });

  it("does not spend when the background rate budget is unconfigured", async () => {
    const deps = dependencies();
    deps.budgetConfigured.mockReturnValueOnce(false);
    const result = await runClaimedTripOpportunityWatch(runInput, deps as never);
    expect(result).toMatchObject({
      resultCode: "config_invalid",
      providerRequestCount: 0,
    });
    expect(deps.checkBudget).not.toHaveBeenCalled();
    expect(deps.calculate).not.toHaveBeenCalled();
  });

  it("requires both org and system-actor paid-route budgets", async () => {
    const deps = dependencies();
    deps.checkBudget
      .mockResolvedValueOnce({ ok: true })
      .mockResolvedValueOnce({ ok: false, retryAfterSeconds: 60 });
    const result = await runClaimedTripOpportunityWatch(runInput, deps as never);
    expect(deps.checkBudget).toHaveBeenNthCalledWith(1, "tripRoute", "org-a", 3);
    expect(deps.checkBudget).toHaveBeenNthCalledWith(
      2,
      "tripRoute",
      "org-a:system:trip-opportunity-watch",
      3
    );
    expect(deps.calculate).not.toHaveBeenCalled();
    expect(result).toMatchObject({ resultCode: "rate_limited", providerRequestCount: 0 });
  });

  it("persists only the post-provider fresh result", async () => {
    const deps = dependencies();
    const result = await runClaimedTripOpportunityWatch(runInput, deps as never);
    expect(deps.calculate).toHaveBeenCalledOnce();
    expect(deps.persist).toHaveBeenCalledOnce();
    expect(result).toMatchObject({
      resultCode: "alerted",
      alertCount: 1,
      providerRequestCount: 3,
      settled: true,
    });
  });

  it("turns a Mapbox error into a typed no-alert result", async () => {
    const deps = dependencies();
    deps.calculate.mockRejectedValueOnce(
      new TripRoutePlanError("mapbox_failed", "provider failed")
    );
    const result = await runClaimedTripOpportunityWatch(runInput, deps as never);
    expect(deps.persist).not.toHaveBeenCalled();
    expect(deps.settle).toHaveBeenCalledWith(
      expect.anything(),
      "worker-1",
      now,
      "provider_unavailable"
    );
    expect(result.alertCount).toBe(0);
  });
});
