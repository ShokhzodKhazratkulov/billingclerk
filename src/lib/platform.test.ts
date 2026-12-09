import { describe, it, expect, afterEach } from "vitest";
import { isMacPlatform, modKeyGlyph } from "./platform";

// These stub globalThis.navigator per-case. NODE-env vitest has no navigator by
// default, so we assign/delete it directly and restore after every test.
const original = Object.getOwnPropertyDescriptor(globalThis, "navigator");

function setNavigator(value: unknown): void {
  Object.defineProperty(globalThis, "navigator", {
    value,
    configurable: true,
    writable: true,
  });
}

afterEach(() => {
  if (original) Object.defineProperty(globalThis, "navigator", original);
  else delete (globalThis as { navigator?: unknown }).navigator;
});

describe("isMacPlatform", () => {
  it("is false when navigator is undefined (server)", () => {
    delete (globalThis as { navigator?: unknown }).navigator;
    expect(isMacPlatform()).toBe(false);
  });

  it("reads userAgentData.platform first (modern source)", () => {
    setNavigator({ userAgentData: { platform: "macOS" }, platform: "Win32" });
    expect(isMacPlatform()).toBe(true);
  });

  it("falls back to navigator.platform when UA-CH absent", () => {
    setNavigator({ platform: "MacIntel" });
    expect(isMacPlatform()).toBe(true);
  });

  it("is case-insensitive on the mac test", () => {
    setNavigator({ platform: "mAcInTeL" });
    expect(isMacPlatform()).toBe(true);
  });

  it("is false on Windows", () => {
    setNavigator({ platform: "Win32" });
    expect(isMacPlatform()).toBe(false);
  });

  it("is false on Linux", () => {
    setNavigator({ userAgentData: { platform: "Linux" }, platform: "Linux x86_64" });
    expect(isMacPlatform()).toBe(false);
  });

  it("is false when both platform sources are missing", () => {
    setNavigator({});
    expect(isMacPlatform()).toBe(false);
  });
});

describe("modKeyGlyph", () => {
  it("returns ⌘ on Mac", () => {
    setNavigator({ platform: "MacIntel" });
    expect(modKeyGlyph()).toBe("⌘");
  });

  it("returns Ctrl off Mac", () => {
    setNavigator({ platform: "Win32" });
    expect(modKeyGlyph()).toBe("Ctrl");
  });

  it("returns Ctrl on server (no navigator)", () => {
    delete (globalThis as { navigator?: unknown }).navigator;
    expect(modKeyGlyph()).toBe("Ctrl");
  });
});
