/**
 * Command-palette recents — unit tests.
 *
 * Covers the three behaviors the palette relies on: newest-first dedup-by-href,
 * the cap, and (most importantly) graceful degradation — a corrupt or absent
 * localStorage value must yield [] and never throw, because a bad stored value
 * must not break the palette open. The vitest env is "node" (no window), so we
 * install a minimal in-memory localStorage + window stub per test.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { getRecents, pushRecent, type RecentEntry } from "./palette-recents";

const pages = ["/a", "/b", "/good", ...Array.from({ length: 10 }, (_, i) => `/p${i}`)].map((href) => ({ href, label: href }));

const KEY = "bc.palette.recents";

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

const entry = (href: string, label = href): RecentEntry => ({ href, label, kind: "page" });

describe("palette-recents", () => {
  let store: Map<string, string>;
  beforeEach(() => {
    store = installStorage();
  });
  afterEach(() => {
    delete (globalThis as unknown as { window?: unknown }).window;
  });

  it("returns [] when nothing is stored", () => {
    expect(getRecents(pages)).toEqual([]);
  });

  it("pushes newest-first", () => {
    pushRecent(entry("/a"), pages);
    pushRecent(entry("/b"), pages);
    expect(getRecents(pages).map((e) => e.href)).toEqual(["/b", "/a"]);
  });

  it("dedups by href, moving the re-picked entry to the front", () => {
    pushRecent(entry("/a"), pages);
    pushRecent(entry("/b"), pages);
    pushRecent(entry("/a"), pages);
    expect(getRecents(pages).map((e) => e.href)).toEqual(["/a", "/b"]);
    // No duplicate /a
    expect(getRecents(pages).filter((e) => e.href === "/a")).toHaveLength(1);
  });

  it("caps the list at 6, dropping the oldest", () => {
    for (let i = 0; i < 10; i++) pushRecent(entry(`/p${i}`), pages);
    const hrefs = getRecents(pages).map((e) => e.href);
    expect(hrefs).toHaveLength(6);
    // newest 6 kept (p9..p4), oldest dropped
    expect(hrefs).toEqual(["/p9", "/p8", "/p7", "/p6", "/p5", "/p4"]);
  });

  it("returns [] (never throws) on a non-JSON stored value", () => {
    store.set(KEY, "not json {{{");
    expect(getRecents(pages)).toEqual([]);
  });

  it("returns [] on a stored value that isn't an array", () => {
    store.set(KEY, JSON.stringify({ href: "/x" }));
    expect(getRecents(pages)).toEqual([]);
  });

  it("drops malformed entries but keeps well-formed ones", () => {
    store.set(
      KEY,
      JSON.stringify([
        { href: "/good", label: "Good", kind: "page" },
        { href: 42 }, // malformed — no string href/label/kind
        { label: "no href", kind: "page" },
      ])
    );
    expect(getRecents(pages).map((e) => e.href)).toEqual(["/good"]);
  });

  it("is a no-op (no throw) when window is absent (SSR)", () => {
    delete (globalThis as unknown as { window?: unknown }).window;
    expect(() => pushRecent(entry("/a"), pages)).not.toThrow();
    expect(getRecents(pages)).toEqual([]);
  });
});
