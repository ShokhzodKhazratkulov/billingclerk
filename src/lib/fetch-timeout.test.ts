/**
 * fetchWithTimeout — unit tests with a mocked hung/slow fetch. The contract:
 * a hung upstream aborts at the deadline with a clear named error (not a
 * forever-pending promise inside a serverless function), a fast response
 * passes through untouched, and a caller-supplied AbortSignal still works.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { fetchWithTimeout, TimeoutError } from "./fetch-timeout";

const realFetch = globalThis.fetch;

function hangingFetch(): typeof fetch {
  // Never resolves on its own; rejects only when the passed signal aborts —
  // exactly how undici behaves on abort.
  return vi.fn((_input: RequestInfo | URL, init?: RequestInit) => {
    return new Promise<Response>((_, reject) => {
      init?.signal?.addEventListener("abort", () =>
        reject(Object.assign(new Error("This operation was aborted"), { name: "AbortError" }))
      );
    });
  }) as unknown as typeof fetch;
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  globalThis.fetch = realFetch;
  vi.useRealTimers();
});

describe("fetchWithTimeout", () => {
  it("returns the response when upstream answers in time", async () => {
    globalThis.fetch = vi.fn(async () => new Response("ok", { status: 200 })) as unknown as typeof fetch;
    const res = await fetchWithTimeout("https://example.test/", { timeoutMs: 1000 });
    expect(res.status).toBe(200);
  });

  it("aborts a hung upstream at the deadline with a TimeoutError naming the host", async () => {
    globalThis.fetch = hangingFetch();
    const p = fetchWithTimeout("https://api.example.test/slow", { timeoutMs: 5_000 }).then(
      () => "resolved",
      (e) => e
    );
    await vi.advanceTimersByTimeAsync(5_001);
    const err = await p;
    expect(err).toBeInstanceOf(TimeoutError);
    expect((err as Error).message).toMatch(/api\.example\.test.*timed out after 5000ms/);
  });

  it("still honors a caller-supplied AbortSignal (whichever fires first wins)", async () => {
    globalThis.fetch = hangingFetch();
    const ctrl = new AbortController();
    const p = fetchWithTimeout("https://example.test/", { timeoutMs: 60_000, signal: ctrl.signal });
    const assertion = expect(p).rejects.toThrow(/aborted/i);
    ctrl.abort();
    await assertion;
  });

  it("clears the timer on success (no dangling timeout keeping the lambda warm)", async () => {
    globalThis.fetch = vi.fn(async () => new Response("ok")) as unknown as typeof fetch;
    await fetchWithTimeout("https://example.test/", { timeoutMs: 30_000 });
    expect(vi.getTimerCount()).toBe(0);
  });
});
