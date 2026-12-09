import { afterEach, describe, expect, it, vi } from "vitest";
import { requestJson, RequestJsonError } from "./request-json";
import { requestTripRoutePlan } from "./use-trip-route";

afterEach(() => vi.unstubAllGlobals());

describe("cancellation after response headers arrive", () => {
  it.each([200, 400, 503])("preserves body-stream AbortError for HTTP %i", async (status) => {
    const aborted = new DOMException("Response body cancelled", "AbortError");
    let body!: ReadableStreamDefaultController<Uint8Array>;
    const response = new Response(new ReadableStream<Uint8Array>({ start(controller) { body = controller; } }), { status });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response));
    const pending = requestJson("/api/trips/example/route-plan");
    const assertion = expect(pending).rejects.toBe(aborted);
    // fetch already resolved; cancellation interrupts response.json(), not fetch.
    await Promise.resolve();
    body.error(aborted);
    await assertion;
  });

  it("preserves late cancellation through the real Trip route caller", async () => {
    const controller = new AbortController();
    const aborted = new DOMException("Superseded route", "AbortError");
    const response = new Response(new ReadableStream<Uint8Array>({
      start(body) { controller.signal.addEventListener("abort", () => body.error(aborted)); },
    }));
    const fetch = vi.fn().mockResolvedValue(response);
    vi.stubGlobal("fetch", fetch);
    const pending = requestTripRoutePlan("trip/1", 2, controller.signal);
    const assertion = expect(pending).rejects.toBe(aborted);
    await Promise.resolve();
    controller.abort();
    await assertion;
    expect(fetch).toHaveBeenCalledWith("/api/trips/trip%2F1/route-plan?version=2", { signal: controller.signal });
  });

  it("still classifies malformed success JSON as a response failure", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("not json", { status: 200 })));
    await expect(requestJson("/api/example")).rejects.toMatchObject({ code: "INVALID_JSON_RESPONSE", status: 200 });
  });

  it("retains HTTP fallback for a non-JSON proxy error", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("<html>Bad gateway</html>", { status: 502 })));
    await expect(requestJson("/api/example")).rejects.toEqual(new RequestJsonError("Request failed (502)", 502, null, {}));
  });
});
