import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";
import {
  invalidatePaidTripQuery,
  invalidateTripCaches,
  tripCompensationKey,
  tripCompensationPoliciesKey,
  tripKeyRoot,
  tripStopReorderMutationKey,
} from "./trip-keys";

describe("invalidateTripCaches", () => {
  it("refreshes every Trip ownership and resource consumer", async () => {
    const invalidateQueries = vi.fn().mockResolvedValue(undefined);
    const cancelQueries = vi.fn().mockResolvedValue(undefined);
    const queryClient = { cancelQueries, invalidateQueries } as unknown as QueryClient;

    await invalidateTripCaches(queryClient);

    expect(invalidateQueries.mock.calls.map(([input]) => input.queryKey)).toEqual(expect.arrayContaining([
      ["trips"],
      ["trip"],
      ["trip-route"],
      ["trips", "unplanned"],
      ["trips", "builder-candidates"],
      ["trips", "scenario-preview"],
      ["trips", "scenario-route"],
      ["trip-assignment-recommendations"],
      ["trip-opportunities"],
      ["trip-opportunity-watch"],
      ["trip-opportunity-alerts"],
      ["trip-report"],
      ["trip-planning-candidates"],
      ["fleet"],
      ["loads"],
      ["drivers"],
      ["loadboard-roster"],
      ["analytics", "revenue"],
      ["pnl"],
    ]));
    expect(invalidateQueries).toHaveBeenCalledTimes(19);
    for (const queryKey of [
      ["trip-route"],
      ["trips", "scenario-route"],
      ["trip-assignment-recommendations"],
      ["trip-opportunities"],
    ]) {
      expect(cancelQueries).toHaveBeenCalledWith({ queryKey });
      expect(invalidateQueries).toHaveBeenCalledWith({
        queryKey,
        refetchType: "none",
      });
    }
  });

  it("does not refetch recommendations for the stale Trip version after a write", async () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const queryKey = ["trip-assignment-recommendations", "trip-1", 0] as const;
    queryClient.setQueryData(queryKey, { status: "ready" });
    const queryFn = vi.fn().mockResolvedValue({ status: "ready" });
    const observer = new QueryObserver(queryClient, {
      queryKey,
      queryFn,
      staleTime: Infinity,
    });
    const unsubscribe = observer.subscribe(() => undefined);

    await invalidateTripCaches(queryClient);
    await Promise.resolve();

    expect(queryFn).not.toHaveBeenCalled();
    unsubscribe();
    queryClient.clear();
  });

  it("never refetches an active paid query while invalidating it", async () => {
    const cancelQueries = vi.fn().mockResolvedValue(undefined);
    const invalidateQueries = vi.fn().mockResolvedValue(undefined);
    const queryClient = { cancelQueries, invalidateQueries } as unknown as QueryClient;

    await invalidatePaidTripQuery(queryClient, ["trip-opportunities"]);

    expect(cancelQueries.mock.invocationCallOrder[0]).toBeLessThan(
      invalidateQueries.mock.invocationCallOrder[0]
    );
    expect(invalidateQueries).toHaveBeenCalledWith({
      queryKey: ["trip-opportunities"],
      refetchType: "none",
    });
  });

  it("does not execute an active paid observer during broad post-write invalidation", async () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const queryKey = ["trip-route", "trip-1", 4, "a".repeat(64)] as const;
    queryClient.setQueryData(queryKey, { status: "ready" });
    const queryFn = vi.fn().mockResolvedValue({ status: "ready" });
    const observer = new QueryObserver(queryClient, {
      queryKey,
      queryFn,
      staleTime: Infinity,
    });
    const unsubscribe = observer.subscribe(() => undefined);

    await invalidateTripCaches(queryClient);
    await Promise.resolve();

    expect(queryFn).not.toHaveBeenCalled();
    unsubscribe();
    queryClient.clear();
  });
});

describe("Trip pay policy cache coherence", () => {
  it("nests the policy list under the Trip prefix the fan-out already invalidates", () => {
    expect(tripCompensationPoliciesKey.slice(0, tripKeyRoot.length)).toEqual([...tripKeyRoot]);
    expect(tripCompensationKey("trip-1").slice(0, tripKeyRoot.length)).toEqual([...tripKeyRoot]);
  });

  it("refetches the policy list after a Trip write, without a new fan-out entry", async () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    queryClient.setQueryData(tripCompensationPoliciesKey, []);
    const queryFn = vi.fn().mockResolvedValue([]);
    const observer = new QueryObserver(queryClient, {
      queryKey: tripCompensationPoliciesKey,
      queryFn,
      staleTime: Infinity,
    });
    const unsubscribe = observer.subscribe(() => undefined);

    await invalidateTripCaches(queryClient);
    await Promise.resolve();

    expect(queryFn).toHaveBeenCalled();
    unsubscribe();
    queryClient.clear();
  });
});

describe("tripStopReorderMutationKey", () => {
  it("lets route readers observe every reorder hook for one Trip", () => {
    expect(tripStopReorderMutationKey("trip-7")).toEqual([
      "trip-write",
      "trip-7",
      "reorder",
    ]);
  });
});
