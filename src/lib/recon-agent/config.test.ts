import { describe, it, expect, vi } from "vitest";

// config.ts is server-only (org-config → with-org → db). Mock the DB seam so importing the
// module for its PURE helpers needs no database; we only test the pure functions here.
vi.mock("@/lib/db", () => ({ default: {} }));
vi.mock("@/lib/with-org", () => ({ withOrg: async (_o: string, fn: (tx: unknown) => unknown) => fn({}) }));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));

import { normalizeNoiseSender, normalizeConfig, isNoiseSender } from "./config";

describe("normalizeNoiseSender (precision-v2)", () => {
  it("lowercases + trims a full email or a @domain; rejects a bare word", () => {
    expect(normalizeNoiseSender("  Mollye.Tatom@Acertusdelivers.com ")).toBe("mollye.tatom@acertusdelivers.com");
    expect(normalizeNoiseSender("@ACERTUSDELIVERS.com")).toBe("@acertusdelivers.com");
    expect(normalizeNoiseSender("nobody")).toBeNull(); // no "@" → rejected
    expect(normalizeNoiseSender("")).toBeNull();
    expect(normalizeNoiseSender("@")).toBeNull();
  });
});

describe("normalizeConfig (precision-v2)", () => {
  it("keeps only valid, deduped, normalized senders", () => {
    const c = normalizeConfig({
      reconNoiseSenders: ["a@b.com", "a@b.com", "@x.com", "junk", 5, "  A@B.com "],
    });
    expect(c.reconNoiseSenders.sort()).toEqual(["@x.com", "a@b.com"]);
  });
  it("garbage → empty list", () => {
    expect(normalizeConfig(null).reconNoiseSenders).toEqual([]);
    expect(normalizeConfig({ reconNoiseSenders: "not-an-array" }).reconNoiseSenders).toEqual([]);
  });
});

describe("isNoiseSender (precision-v2)", () => {
  it("matches a full address exactly, and a @domain by the sender's domain", () => {
    expect(isNoiseSender("Mollye.Tatom@acertusdelivers.com", ["mollye.tatom@acertusdelivers.com"])).toBe(true);
    expect(isNoiseSender("anyone@acertusdelivers.com", ["@acertusdelivers.com"])).toBe(true);
    expect(isNoiseSender("anyone@montway.com", ["@acertusdelivers.com"])).toBe(false);
    expect(isNoiseSender("", ["@acertusdelivers.com"])).toBe(false);
    expect(isNoiseSender("a@b.com", [])).toBe(false);
  });
});
