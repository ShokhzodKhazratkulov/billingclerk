import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requestJson: vi.fn(),
}));

vi.mock("@tanstack/react-query", () => ({
  useQuery: vi.fn((options: unknown) => options),
}));
vi.mock("@/lib/hooks/request-json", () => ({
  requestJson: (...args: unknown[]) => mocks.requestJson(...args),
}));

import { useTripScenarioRoute } from "./use-trip-scenario-route";

beforeEach(() => vi.clearAllMocks());

describe("paid Trip scenario route hook", () => {
  it("never reruns paid Mapbox work on remount, focus, or reconnect", async () => {
    const input = {
      scenarioFingerprint: "a".repeat(64),
      scenario: {
        driverId: "driver-1",
        pickupDate: "2026-08-23",
        truckId: null,
        trailerId: null,
        loadIds: ["load-1"],
        candidates: [],
      },
    };
    const query = useTripScenarioRoute(input) as unknown as {
      refetchOnWindowFocus: boolean;
      refetchOnReconnect: boolean;
      refetchOnMount: boolean;
      staleTime: number;
      retry: boolean;
      queryFn: (context: { signal: AbortSignal }) => Promise<unknown>;
    };

    expect(query.staleTime).toBe(Infinity);
    expect(query.refetchOnMount).toBe(false);
    expect(query.refetchOnWindowFocus).toBe(false);
    expect(query.refetchOnReconnect).toBe(false);
    expect(query.retry).toBe(false);

    const controller = new AbortController();
    await query.queryFn({ signal: controller.signal });
    expect(mocks.requestJson).toHaveBeenCalledWith(
      "/api/trips/scenarios/route",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify(input),
        signal: controller.signal,
      })
    );
  });
});
