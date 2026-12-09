/**
 * Billing tab preference — unit tests.
 *
 * Covers read/write round-trip, validation against the 2 tab literals (a
 * garbage/foreign stored value must degrade to null, never throw or leak an
 * invalid tab into the caller's state), and the SSR/no-window guard. The
 * vitest env is "node" (no window), so we install a minimal in-memory
 * localStorage + window stub per test — same recipe as dispatch-mode-pref.test.ts.
 *
 * "customers" was removed as a valid tab (WS-2, 2026-07-20): the Customers/AR
 * nav tab is hidden, but CustomersSection/its data/route stay intact — only
 * the tab-enum membership changed. A stored or deep-linked "customers" value
 * must now degrade like any other garbage value (see below), never crash or
 * leak into the caller as a valid tab.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { getStoredBillingTab, setStoredBillingTab, BILLING_TABS } from "./billing-tab-pref";
import { enumCodec } from "./hooks/use-url-state";

const KEY = "bc.billing.tab";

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

describe("billing-tab-pref", () => {
  let store: Map<string, string>;
  beforeEach(() => {
    store = installStorage();
  });
  afterEach(() => {
    delete (globalThis as unknown as { window?: unknown }).window;
  });

  it("returns null when nothing is stored", () => {
    expect(getStoredBillingTab()).toBeNull();
  });

  it("valid tabs are exactly {billing, payments}", () => {
    expect(BILLING_TABS).toEqual(["billing", "payments"]);
  });

  it("round-trips each of the 2 valid tabs", () => {
    for (const t of ["billing", "payments"] as const) {
      setStoredBillingTab(t);
      expect(getStoredBillingTab()).toBe(t);
      expect(store.get(KEY)).toBe(t);
    }
  });

  it("overwrites the previous value (last-write-wins)", () => {
    setStoredBillingTab("payments");
    setStoredBillingTab("billing");
    expect(getStoredBillingTab()).toBe("billing");
  });

  it("returns null (never throws) on a garbage stored value", () => {
    store.set(KEY, "not-a-tab");
    expect(getStoredBillingTab()).toBeNull();
  });

  it("a stored/deep-linked 'customers' value degrades to null (nav-removed tab, WS-2)", () => {
    store.set(KEY, "customers");
    expect(getStoredBillingTab()).toBeNull();
  });

  it("returns null on a stored value that isn't a plain enum string", () => {
    store.set(KEY, JSON.stringify({ tab: "payments" }));
    expect(getStoredBillingTab()).toBeNull();
  });

  it("does not collide with the dispatch mode key", () => {
    store.set("bc.dispatch.mode", "week");
    expect(getStoredBillingTab()).toBeNull();
  });

  it("is a no-op (no throw) when window is absent (SSR)", () => {
    delete (globalThis as unknown as { window?: unknown }).window;
    expect(() => setStoredBillingTab("payments")).not.toThrow();
    expect(getStoredBillingTab()).toBeNull();
  });

  it("swallows a localStorage write failure (private mode / quota)", () => {
    (globalThis as unknown as { window: unknown }).window = {
      localStorage: {
        getItem: () => {
          throw new Error("denied");
        },
        setItem: () => {
          throw new Error("quota");
        },
      },
    };
    expect(() => setStoredBillingTab("payments")).not.toThrow();
    expect(getStoredBillingTab()).toBeNull();
  });
});

describe("billing-tab-pref × ?tab= URL codec (enumCodec)", () => {
  const tabUrlCodec = enumCodec(BILLING_TABS);

  it("decodes each valid tab", () => {
    for (const t of BILLING_TABS) {
      expect(tabUrlCodec.decode(t)).toBe(t);
    }
  });

  it("a deep-linked ?tab=customers decodes to null (billing-view falls back to its 'billing' default, no crash/blank panel)", () => {
    expect(tabUrlCodec.decode("customers")).toBeNull();
  });

  it("rejects any other unknown tab value", () => {
    expect(tabUrlCodec.decode("bogus")).toBeNull();
  });
});
