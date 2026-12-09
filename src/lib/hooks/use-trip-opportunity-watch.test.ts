import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  cancelQueries: vi.fn().mockResolvedValue(undefined),
  invalidateQueries: vi.fn().mockResolvedValue(undefined),
  requestJson: vi.fn(),
  success: vi.fn(),
  error: vi.fn(),
}));

vi.mock("@tanstack/react-query", () => ({
  useMutation: vi.fn((options: unknown) => options),
  useQuery: vi.fn((options: unknown) => options),
  useQueryClient: vi.fn(() => ({
    cancelQueries: mocks.cancelQueries,
    invalidateQueries: mocks.invalidateQueries,
  })),
}));
vi.mock("@/components/kit/toast", () => ({
  toast: { success: mocks.success, error: mocks.error },
}));
vi.mock("@/lib/hooks/request-json", () => ({
  requestJson: (...args: unknown[]) => mocks.requestJson(...args),
}));

import {
  tripOpportunityAlertsKey,
  tripOpportunityWatchKey,
  useAcceptTripOpportunityAlert,
  useDismissTripOpportunityAlert,
  useSaveTripOpportunityWatch,
  useTripOpportunityAlerts,
  useTripOpportunityWatch,
  useViewTripOpportunityAlert,
} from "./use-trip-opportunity-watch";

beforeEach(() => vi.clearAllMocks());

describe("Trip opportunity watch hooks", () => {
  it("reads one Trip watch and its private in-app alerts", async () => {
    const watch = useTripOpportunityWatch("trip 1", true) as unknown as {
      queryKey: readonly unknown[];
      queryFn: (context: { signal: AbortSignal }) => Promise<unknown>;
    };
    const alerts = useTripOpportunityAlerts("trip 1", true) as unknown as {
      queryKey: readonly unknown[];
      queryFn: (context: { signal: AbortSignal }) => Promise<unknown>;
    };
    const controller = new AbortController();

    expect(watch.queryKey).toEqual(tripOpportunityWatchKey("trip 1"));
    expect(alerts.queryKey).toEqual(tripOpportunityAlertsKey("trip 1", 12));
    await watch.queryFn({ signal: controller.signal });
    await alerts.queryFn({ signal: controller.signal });
    expect(mocks.requestJson).toHaveBeenNthCalledWith(
      1,
      "/api/trips/trip%201/opportunity-watch",
      { signal: controller.signal }
    );
    expect(mocks.requestJson).toHaveBeenNthCalledWith(
      2,
      "/api/trips/opportunity-alerts?tripId=trip%201&limit=12",
      { signal: controller.signal }
    );
  });

  it("saves a strict watch and refreshes both watch and alert state", async () => {
    const mutation = useSaveTripOpportunityWatch("trip-1") as unknown as {
      mutationFn: (input: Record<string, unknown>) => Promise<unknown>;
      onSuccess: () => Promise<void>;
    };
    const input = {
      expectedVersion: null,
      cadenceMinutes: 60,
      maxIncrementalDistanceMeters: 402_336,
      minGrossPerIncrementalMileCents: 200,
      minConfirmedGrossCents: null,
      minDeadheadReductionMeters: null,
      maxAlertsPerRun: 3,
      alertTtlMinutes: 1_440,
    };

    await mutation.mutationFn(input);
    expect(mocks.requestJson).toHaveBeenCalledWith(
      "/api/trips/trip-1/opportunity-watch",
      expect.objectContaining({ method: "PUT", body: JSON.stringify(input) })
    );
    await mutation.onSuccess();
    expect(mocks.invalidateQueries).toHaveBeenCalledWith({
      queryKey: tripOpportunityWatchKey("trip-1"),
    });
    expect(mocks.invalidateQueries).toHaveBeenCalledWith({
      queryKey: tripOpportunityAlertsKey("trip-1"),
    });
  });

  it("dismisses by alert version and refreshes the Trip alert list", async () => {
    const mutation = useDismissTripOpportunityAlert("trip-1") as unknown as {
      mutationFn: (input: { alertId: string; input: { expectedVersion: number } }) => Promise<unknown>;
      onSuccess: () => Promise<void>;
    };

    await mutation.mutationFn({ alertId: "alert/1", input: { expectedVersion: 4 } });
    expect(mocks.requestJson).toHaveBeenCalledWith(
      "/api/trips/opportunity-alerts/alert%2F1/dismiss",
      expect.objectContaining({ body: '{"expectedVersion":4}' })
    );
    await mutation.onSuccess();
    expect(mocks.invalidateQueries).toHaveBeenCalledWith({
      queryKey: tripOpportunityAlertsKey("trip-1"),
    });
  });

  it("marks a reviewed alert through the versioned view action", async () => {
    const mutation = useViewTripOpportunityAlert("trip-1") as unknown as {
      mutationFn: (input: { alertId: string; input: { expectedVersion: number } }) => Promise<unknown>;
      onSuccess: () => Promise<void>;
    };

    await mutation.mutationFn({ alertId: "alert/2", input: { expectedVersion: 7 } });
    expect(mocks.requestJson).toHaveBeenCalledWith(
      "/api/trips/opportunity-alerts/alert%2F2/view",
      expect.objectContaining({ body: '{"expectedVersion":7}' })
    );
    await mutation.onSuccess();
    expect(mocks.invalidateQueries).toHaveBeenCalledWith({
      queryKey: tripOpportunityAlertsKey("trip-1"),
    });
  });

  it("accepts an alert through the atomic quick-action endpoint", async () => {
    const mutation = useAcceptTripOpportunityAlert("trip-1") as unknown as {
      mutationFn: (input: { alertId: string; input: Record<string, unknown> }) => Promise<unknown>;
      onSuccess: () => Promise<void>;
    };
    const input = {
      alertId: "alert-1",
      input: { requestId: "request-1", expectedVersion: 3 },
    };

    await mutation.mutationFn(input);
    expect(mocks.requestJson).toHaveBeenCalledWith(
      "/api/trips/opportunity-alerts/alert-1/accept",
      expect.objectContaining({
        method: "POST",
        body: '{"requestId":"request-1","expectedVersion":3}',
      })
    );
    await mutation.onSuccess();
    expect(mocks.invalidateQueries).toHaveBeenCalledWith({ queryKey: ["trip"] });
    expect(mocks.invalidateQueries).toHaveBeenCalledWith({
      queryKey: ["trip-opportunity-alerts"],
    });
  });
});
