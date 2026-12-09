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
  tripOpportunitiesKey,
  useAcceptTripOpportunity,
  useTripOpportunities,
} from "./use-trip-opportunities";

beforeEach(() => vi.clearAllMocks());

describe("Trip opportunity hooks", () => {
  it("keeps paid matching opt-in and forwards TanStack cancellation", async () => {
    const query = useTripOpportunities("trip 1", 7, false) as unknown as {
      queryKey: readonly unknown[];
      enabled: boolean;
      staleTime: number;
      refetchOnMount: boolean;
      refetchOnWindowFocus: boolean;
      refetchOnReconnect: boolean;
      retry: boolean;
      queryFn: (context: { signal: AbortSignal }) => Promise<unknown>;
    };
    const controller = new AbortController();

    expect(query.queryKey).toEqual(tripOpportunitiesKey("trip 1", 7));
    expect(query.enabled).toBe(false);
    expect(query.staleTime).toBe(Infinity);
    expect(query.refetchOnMount).toBe(false);
    expect(query.refetchOnWindowFocus).toBe(false);
    expect(query.refetchOnReconnect).toBe(false);
    expect(query.retry).toBe(false);
    await query.queryFn({ signal: controller.signal });
    expect(mocks.requestJson).toHaveBeenCalledWith(
      "/api/trips/trip%201/opportunities?version=7",
      { signal: controller.signal }
    );
  });

  it("accepts the reviewed fingerprint and invalidates every Trip consumer", async () => {
    const mutation = useAcceptTripOpportunity("trip 1") as unknown as {
      mutationFn: (input: Record<string, unknown>) => Promise<unknown>;
      onSuccess: () => Promise<void>;
      onError: (error: Error) => void;
    };
    const input = {
      requestId: "99de8794-c169-44e5-b04d-878ef19f5335",
      expectedVersion: 7,
      loadId: "load-2",
      sourceFingerprint: "a".repeat(64),
    };

    await mutation.mutationFn(input);
    expect(mocks.requestJson).toHaveBeenCalledWith(
      "/api/trips/trip%201/opportunities/accept",
      expect.objectContaining({ method: "POST", body: JSON.stringify(input) })
    );

    await mutation.onSuccess();
    expect(mocks.invalidateQueries).toHaveBeenCalledWith({ queryKey: ["trip"] });
    expect(mocks.invalidateQueries).toHaveBeenCalledWith({
      queryKey: ["trip-opportunities"],
      refetchType: "none",
    });
    expect(mocks.success).toHaveBeenCalledOnce();

    mutation.onError(new Error("Refresh suggestions."));
    expect(mocks.invalidateQueries).toHaveBeenCalledWith({ queryKey: ["trip", "trip 1"] });
    await vi.waitFor(() => expect(mocks.invalidateQueries).toHaveBeenCalledWith({
      queryKey: ["trip-opportunities"],
      refetchType: "none",
    }));
    expect(mocks.cancelQueries).toHaveBeenCalledWith({ queryKey: ["trip-opportunities"] });
    expect(mocks.error).toHaveBeenCalledWith("Refresh suggestions.");
  });
});
