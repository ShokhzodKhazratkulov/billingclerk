import { readFileSync } from "node:fs";

import {
  MutationObserver,
  QueryClient,
  QueryObserver,
} from "@tanstack/react-query";
import {
  afterEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import {
  refreshTripAfterStaleRoute,
  requestTripRoutePlan,
  TripRoutePreviewRequestOwner,
  tripRouteHref,
  tripRouteReadsEnabled,
} from "./use-trip-route";
import {
  tripKey,
  tripRouteKey,
  tripStopReorderMutationKey,
} from "./trip-keys";
import { RequestJsonError } from "./request-json";

const hookSource = readFileSync(
  new URL("./use-trip-route.ts", import.meta.url),
  "utf8"
);

afterEach(() => {
  vi.unstubAllGlobals();
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((onResolve, onReject) => {
    resolve = onResolve;
    reject = onReject;
  });
  return { promise, resolve, reject };
}

async function proveRouteReadResumes(outcome: "success" | "rollback") {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const write = deferred<void>();
  const mutation = new MutationObserver(queryClient, {
    mutationKey: tripStopReorderMutationKey("trip-1"),
    mutationFn: () => write.promise,
  });
  const routeRequest = vi.fn().mockResolvedValue({ status: "ready" });
  const pendingMutation = mutation.mutate();
  await Promise.resolve();

  const pendingCount = queryClient.isMutating({
    mutationKey: tripStopReorderMutationKey("trip-1"),
  });
  const route = new QueryObserver(queryClient, {
    queryKey: tripRouteKey("trip-1", 8, "a".repeat(64)),
    queryFn: routeRequest,
    enabled: tripRouteReadsEnabled(pendingCount),
    retry: false,
  });
  const unsubscribe = route.subscribe(() => undefined);

  expect(pendingCount).toBe(1);
  expect(routeRequest).not.toHaveBeenCalled();

  if (outcome === "success") write.resolve();
  else write.reject(new Error("server rejected reorder"));
  await pendingMutation.catch(() => undefined);

  const settledCount = queryClient.isMutating({
    mutationKey: tripStopReorderMutationKey("trip-1"),
  });
  route.setOptions({
    queryKey: tripRouteKey("trip-1", 7, "b".repeat(64)),
    queryFn: routeRequest,
    enabled: tripRouteReadsEnabled(settledCount),
    retry: false,
  });
  await vi.waitFor(() => expect(routeRequest).toHaveBeenCalledTimes(1));

  expect(settledCount).toBe(0);
  unsubscribe();
  queryClient.clear();
}

describe("Trip route read/reorder seam", () => {
  it("encodes route identifiers and versions", () => {
    expect(tripRouteHref("trip / 1", 7)).toBe(
      "/api/trips/trip%20%2F%201/route-plan?version=7"
    );
  });

  it("gives unchanged Trip versions distinct cache identities when money authority changes", () => {
    expect(tripRouteKey("trip-1", 7, "a".repeat(64))).not.toEqual(
      tripRouteKey("trip-1", 7, "b".repeat(64))
    );
  });

  it("never repeats a paid route read because the view remounts, focuses, or reconnects", () => {
    expect(hookSource).toContain("staleTime: Infinity");
    expect(hookSource).toContain("refetchOnMount: false");
    expect(hookSource).toContain("refetchOnWindowFocus: false");
    expect(hookSource).toContain("refetchOnReconnect: false");
    expect(hookSource).toContain("retry: false");
  });

  it("does not issue a future-version route read during a pending reorder", async () => {
    await proveRouteReadResumes("success");
  });

  it("resumes the canonical route read after an optimistic rollback", async () => {
    await proveRouteReadResumes("rollback");
  });

  it("passes TanStack cancellation through to the browser fetch", async () => {
    let observedSignal: AbortSignal | null = null;
    const fetcher = vi.fn((_input: RequestInfo | URL, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        observedSignal = init?.signal ?? null;
        observedSignal?.addEventListener(
          "abort",
          () => reject(new DOMException("cancelled", "AbortError")),
          { once: true }
        );
      })
    );
    vi.stubGlobal("fetch", fetcher);
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const observer = new QueryObserver(queryClient, {
      queryKey: tripRouteKey("trip-1", 7, "a".repeat(64)),
      queryFn: ({ signal }) => requestTripRoutePlan("trip-1", 7, signal),
    });
    const unsubscribe = observer.subscribe(() => undefined);
    await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(1));

    unsubscribe();

    await vi.waitFor(() => expect(observedSignal?.aborted).toBe(true));
    queryClient.clear();
  });

  it("cancels superseded and unmounted optimization previews", () => {
    const owner = new TripRoutePreviewRequestOwner();
    const first = owner.start();
    const second = owner.start();

    expect(first.aborted).toBe(true);
    expect(second.aborted).toBe(false);

    owner.finish(first);
    const third = owner.start();
    expect(second.aborted).toBe(true);
    expect(third.aborted).toBe(false);

    owner.cancel();
    expect(third.aborted).toBe(true);
  });

  it("cancels a pending preview when Trip identity or version changes", () => {
    expect(hookSource).toMatch(
      /\(\) => \(\) => requestOwner\.cancel\(\),\s*\[requestOwner, tripId, version\]/
    );
  });

  it("refetches the authoritative Trip after a stale route response", async () => {
    const queryClient = new QueryClient();
    const invalidate = vi.spyOn(queryClient, "invalidateQueries")
      .mockResolvedValue(undefined);
    const stale = new RequestJsonError("changed", 409, "TRIP_ROUTE_STALE");

    await expect(
      refreshTripAfterStaleRoute(queryClient, "trip-1", stale)
    ).resolves.toBe(true);
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: tripKey("trip-1"),
      exact: true,
    });
    queryClient.clear();
  });

  it("leaves the Trip cache alone for an unrelated route failure", async () => {
    const queryClient = new QueryClient();
    const invalidate = vi.spyOn(queryClient, "invalidateQueries");

    await expect(
      refreshTripAfterStaleRoute(queryClient, "trip-1", new Error("offline"))
    ).resolves.toBe(false);
    expect(invalidate).not.toHaveBeenCalled();
    queryClient.clear();
  });
});
