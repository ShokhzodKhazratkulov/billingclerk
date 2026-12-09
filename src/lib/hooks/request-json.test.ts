import { describe, it, expect, vi, afterEach } from "vitest";
import { RequestJsonError, requestJson } from "./request-json";

// NODE-env vitest (no jsdom): fetch and window are stubbed by hand and restored
// in afterEach so cases don't bleed into each other.
type MockLocation = { pathname: string; search: string; assign: ReturnType<typeof vi.fn> };

function stubWindow(pathname: string, search: string): MockLocation {
  const location: MockLocation = { pathname, search, assign: vi.fn() };
  (globalThis as { window?: unknown }).window = { location } as unknown as Window & typeof globalThis;
  return location;
}

function stubFetch(status: number, body: unknown) {
  const res = {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as unknown as Response;
  global.fetch = vi.fn().mockResolvedValue(res);
}

function stubInvalidJson(status = 200) {
  global.fetch = vi.fn().mockResolvedValue({
    ok: true,
    status,
    json: async () => { throw new SyntaxError("Unexpected end of JSON input"); },
  } as unknown as Response);
}

afterEach(() => {
  vi.restoreAllMocks();
  delete (globalThis as { window?: unknown }).window;
});

describe("requestJson session-expiry redirect", () => {
  it("(a) 401 on an app page redirects to /login?next=<encoded> and rejects", async () => {
    const location = stubWindow("/dispatch", "?view=board");
    stubFetch(401, { error: "Unauthorized" });

    await expect(requestJson("/api/loads")).rejects.toThrow(
      "Session expired — redirecting to sign-in.",
    );
    expect(location.assign).toHaveBeenCalledTimes(1);
    expect(location.assign).toHaveBeenCalledWith(
      "/login?next=" + encodeURIComponent("/dispatch?view=board"),
    );
  });

  it("(b) 401 while already on /login does NOT redirect and keeps server message", async () => {
    const location = stubWindow("/login", "?next=%2Fdispatch");
    stubFetch(401, { error: "Session missing" });

    await expect(requestJson("/api/session")).rejects.toThrow("Session missing");
    expect(location.assign).not.toHaveBeenCalled();
  });

  it("(c) 401 with window undefined (server-side) does not crash and rejects plainly", async () => {
    stubFetch(401, { error: "Unauthorized" });

    await expect(requestJson("/api/loads")).rejects.toThrow("Unauthorized");
  });

  it("(d) 400 never redirects and preserves the existing thrown message", async () => {
    const location = stubWindow("/dispatch", "");
    stubFetch(400, { error: "Bad request" });

    await expect(requestJson("/api/loads")).rejects.toThrow("Bad request");
    expect(location.assign).not.toHaveBeenCalled();
  });

  it("(e) 200 resolves with the parsed body", async () => {
    stubFetch(200, { id: "load_1" });

    await expect(requestJson<{ id: string }>("/api/loads/load_1")).resolves.toEqual({
      id: "load_1",
    });
  });

  it("preserves a structured conflict code for action-oriented recovery", async () => {
    stubFetch(409, { error: "A correction reason is required", code: "REASON_REQUIRED" });

    const error = await requestJson("/api/orders/order_1/vehicles").catch((value) => value);
    expect(error).toBeInstanceOf(RequestJsonError);
    expect(error).toMatchObject({
      message: "A correction reason is required",
      status: 409,
      code: "REASON_REQUIRED",
    });
  });

  it("rejects malformed or empty JSON even when HTTP status is 200", async () => {
    stubInvalidJson();
    await expect(requestJson("/api/loads")).rejects.toMatchObject({
      status: 200,
      code: "INVALID_JSON_RESPONSE",
    });
  });

  it("preserves AbortError so Query cancellation is not retried as a network outage", async () => {
    const aborted = new DOMException("cancelled", "AbortError");
    global.fetch = vi.fn().mockRejectedValue(aborted);

    await expect(requestJson("/api/trips/trip-1/route-plan")).rejects.toBe(aborted);
  });
});
