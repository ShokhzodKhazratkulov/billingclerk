/**
 * Dispatch mode preference — unit tests.
 *
 * Covers read/write round-trip, validation against the 3 mode literals (a
 * garbage/foreign stored value must degrade to null, never throw or leak an
 * invalid mode into the caller's state), and the SSR/no-window guard. The
 * vitest env is "node" (no window), so we install a minimal in-memory
 * localStorage + window stub per test — same recipe as palette-recents.test.ts.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { getStoredDispatchMode, setStoredDispatchMode } from "./dispatch-mode-pref";

const KEY = "bc.dispatch.mode";

function installStorage(): Map<string, string> {
  const store = new Map<string, string>();
  const localStorage = {
    getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  };
  (globalThis as unknown as { window: unknown }).window = { localStorage };
  return store;
}

describe("dispatch-mode-pref", () => {
  let store: Map<string, string>;
  beforeEach(() => {
    store = installStorage();
  });
  afterEach(() => {
    delete (globalThis as unknown as { window?: unknown }).window;
  });

  it("returns null when nothing is stored", () => {
    expect(getStoredDispatchMode()).toBeNull();
  });

  it("round-trips a stored mode", () => {
    setStoredDispatchMode("board");
    expect(getStoredDispatchMode()).toBe("board");
    expect(store.get(KEY)).toBe("board");
  });

  it("round-trips each of the 3 valid modes", () => {
    for (const m of ["table", "board", "week"] as const) {
      setStoredDispatchMode(m);
      expect(getStoredDispatchMode()).toBe(m);
    }
  });

  it("overwrites the previous value (last-write-wins)", () => {
    setStoredDispatchMode("table");
    setStoredDispatchMode("week");
    expect(getStoredDispatchMode()).toBe("week");
  });

  it("returns null (never throws) on a garbage stored value", () => {
    store.set(KEY, "not-a-mode");
    expect(getStoredDispatchMode()).toBeNull();
  });

  it("returns null on a stored value that isn't a string", () => {
    store.set(KEY, JSON.stringify({ mode: "week" }));
    expect(getStoredDispatchMode()).toBeNull();
  });

  it("is a no-op (no throw) when window is absent (SSR)", () => {
    delete (globalThis as unknown as { window?: unknown }).window;
    expect(() => setStoredDispatchMode("week")).not.toThrow();
    expect(getStoredDispatchMode()).toBeNull();
  });
});
