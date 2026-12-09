import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getRecents, pushRecent } from "./palette-recents";
const pages = [{ href: "/drivers", label: "Drivers" }, { href: "/billing", label: "Billing" }];
const key = "bc.palette.recents";
let storage: Map<string, string>;
beforeEach(() => {
  storage = new Map();
  vi.stubGlobal("window", { localStorage: {
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => storage.set(k, v),
    removeItem: (k: string) => storage.delete(k),
  } });
});
afterEach(() => vi.unstubAllGlobals());
describe("persistent palette history privacy", () => {
  it("removes legacy tenant labels before another account can read history", () => {
    storage.set(key, JSON.stringify([
      { href: "/drivers?driver=private-id", label: "Private driver", kind: "driver" },
      { href: "/billing", label: "Private label on a page", kind: "page" },
    ]));
    expect(getRecents(pages)).toEqual([{ href: "/billing", label: "Billing", kind: "page" }]);
    expect(storage.get(key)).not.toContain("Private");
    expect(storage.get(key)).not.toContain("private-id");
    // A fresh reader shares storage but never receives the previous identity's data.
    expect(getRecents(pages)).toEqual([{ href: "/billing", label: "Billing", kind: "page" }]);
  });
  it.each(["driver", "customer", "load"] as const)("does not persist %s labels or record URLs", (kind) => {
    pushRecent({ href: "/drivers?driver=private-id", label: "Private record", kind }, pages);
    expect(getRecents(pages)).toEqual([]);
    expect([...storage.values()].join()).not.toContain("Private");
  });
  it("accepts only exact known page paths and canonical labels", () => {
    for (const href of ["/drivers?driver=private", "/drivers#private", "//evil.test", "/unknown"]) {
      pushRecent({ href, label: "Private record", kind: "page" }, pages);
    }
    pushRecent({ href: "/drivers", label: "Injected label", kind: "page" }, pages);
    expect(getRecents(pages)).toEqual([{ href: "/drivers", label: "Drivers", kind: "page" }]);
    expect(storage.get(key)).not.toContain("Injected");
  });
  it("purges invalid storage instead of preserving raw labels", () => {
    storage.set(key, "not json: private label");
    expect(getRecents(pages)).toEqual([]);
    expect(storage.has(key)).toBe(false);
  });
  it("never returns private data when storage cleanup fails", () => {
    storage.set(key, JSON.stringify([
      { href: "/drivers?driver=private", label: "Private", kind: "driver" },
      { href: "/billing", label: "Private", kind: "page" },
    ]));
    window.localStorage.setItem = () => { throw new Error("unavailable"); };
    window.localStorage.removeItem = () => { throw new Error("unavailable"); };
    expect(getRecents(pages)).toEqual([{ href: "/billing", label: "Billing", kind: "page" }]);
    expect(() => pushRecent({ href: "/drivers", label: "Injected", kind: "page" }, pages)).not.toThrow();
  });
  it("deduplicates legacy static pages and discards unrecognized kinds", () => {
    storage.set(key, JSON.stringify([
      { href: "/billing", label: "first", kind: "page" },
      { href: "/billing", label: "second", kind: "page" },
      { href: "/drivers", label: "invalid", kind: "secret" },
    ]));
    expect(getRecents(pages)).toEqual([{ href: "/billing", label: "Billing", kind: "page" }]);
  });

});
