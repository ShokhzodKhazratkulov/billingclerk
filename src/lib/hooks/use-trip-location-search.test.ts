import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requestJson: vi.fn(),
}));

vi.mock("@tanstack/react-query", () => ({
  useMutation: vi.fn((options: unknown) => options),
  useQuery: vi.fn((options: unknown) => options),
}));
vi.mock("@/lib/hooks/request-json", () => ({
  requestJson: (...args: unknown[]) => mocks.requestJson(...args),
}));

import {
  useRetrieveTripLocation,
  useTripLocationSuggestions,
} from "./use-trip-location-search";

beforeEach(() => vi.clearAllMocks());

describe("paid Trip location-search hook", () => {
  it("runs only for a typed query and never repeats on remount, focus, or reconnect", async () => {
    mocks.requestJson.mockResolvedValue({
      action: "suggest",
      suggestions: [],
      attribution: "© Mapbox",
    });
    const query = useTripLocationSuggestions("  Boston  ", "session-1", true) as unknown as {
      enabled: boolean;
      refetchOnWindowFocus: boolean;
      refetchOnReconnect: boolean;
      refetchOnMount: boolean;
      staleTime: number;
      retry: boolean;
      queryFn: (context: { signal: AbortSignal }) => Promise<unknown>;
    };

    expect(query.enabled).toBe(true);
    expect(query.staleTime).toBe(Infinity);
    expect(query.refetchOnMount).toBe(false);
    expect(query.refetchOnWindowFocus).toBe(false);
    expect(query.refetchOnReconnect).toBe(false);
    expect(query.retry).toBe(false);

    const controller = new AbortController();
    await expect(query.queryFn({ signal: controller.signal })).resolves.toEqual({
      suggestions: [],
      attribution: "© Mapbox",
    });
    expect(mocks.requestJson).toHaveBeenCalledWith(
      "/api/trips/location-search",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({
          action: "suggest",
          query: "Boston",
          sessionToken: "session-1",
        }),
        signal: controller.signal,
      })
    );
  });

  it("keeps permanent-result attribution beside the selected location", async () => {
    const location = {
      name: "Irving, TX",
      address: "1215 East Airport Freeway, Irving, Texas 75062, United States",
      city: "Irving",
      state: "TX",
      postalCode: "75062",
      locationType: "address",
      latitude: 32.84,
      longitude: -96.95,
      storage: "permanent",
      receipt: "signed-receipt",
    };
    mocks.requestJson.mockResolvedValue({
      action: "retrieve",
      location,
      attribution: "Permanent Geocoding attribution",
    });
    const mutation = useRetrieveTripLocation() as unknown as {
      retry: boolean;
      mutationFn: (input: { mapboxId: string; sessionToken: string }) => Promise<unknown>;
    };
    expect(mutation.retry).toBe(false);
    await expect(mutation.mutationFn({
      mapboxId: "address-1",
      sessionToken: "session-1",
    })).resolves.toEqual({
      location,
      attribution: "Permanent Geocoding attribution",
    });
  });
});
