import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Unit tests for tmaJson's status → error-type/message mapping. Pure fetch
 * mock (vi.stubGlobal), no jsdom — mirrors webapp.test.ts's global-stub style.
 * initDataRaw is stubbed so these tests don't depend on a Telegram WebApp
 * global being present.
 */
vi.mock("@/lib/tma/platform/telegram-host", () => ({ initDataRaw: () => "query_id=AA&hash=ab12" }));

import { tmaJson, TmaAuthError, TmaNotConfiguredError } from "./request";

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn());
});

describe("tmaJson — 401 mapping", () => {
  it("throws a TmaAuthError with the session-expiry copy on a 401", async () => {
    vi.mocked(fetch).mockResolvedValue(jsonResponse(401, { error: "Unauthorized" }));

    await expect(tmaJson("/api/tma/loads")).rejects.toMatchObject({
      name: "TmaAuthError",
      message: "Session expired — close and reopen the app from Telegram.",
    });
  });

  it("throws an actual TmaAuthError instance (screens branch on instanceof)", async () => {
    vi.mocked(fetch).mockResolvedValue(jsonResponse(401, {}));
    await expect(tmaJson("/api/tma/loads")).rejects.toBeInstanceOf(TmaAuthError);
  });
});

describe("tmaJson — other status mappings unchanged", () => {
  it("throws TmaNotConfiguredError on a 503", async () => {
    vi.mocked(fetch).mockResolvedValue(jsonResponse(503, {}));
    await expect(tmaJson("/api/tma/loads")).rejects.toBeInstanceOf(TmaNotConfiguredError);
  });

  it("surfaces the server error message on a 429", async () => {
    vi.mocked(fetch).mockResolvedValue(jsonResponse(429, { error: "Slow down" }));
    await expect(tmaJson("/api/tma/loads")).rejects.toThrow("Slow down");
  });

  it("surfaces the server error message on a generic non-ok status", async () => {
    vi.mocked(fetch).mockResolvedValue(jsonResponse(500, { error: "Boom" }));
    await expect(tmaJson("/api/tma/loads")).rejects.toThrow("Boom");
  });

  it("resolves the parsed JSON body on success", async () => {
    vi.mocked(fetch).mockResolvedValue(jsonResponse(200, { ok: true }));
    await expect(tmaJson("/api/tma/loads")).resolves.toEqual({ ok: true });
  });
});
