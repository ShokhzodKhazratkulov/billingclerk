import { describe, it, expect } from "vitest";
import { safeNext } from "./safe-next";

describe("safeNext", () => {
  it("falls back to / when absent or empty", () => {
    expect(safeNext(null)).toBe("/");
    expect(safeNext("")).toBe("/");
  });

  it("honors same-origin relative paths", () => {
    expect(safeNext("/dispatch")).toBe("/dispatch");
    expect(safeNext("/dispatch?view=board&week=2026-06-29")).toBe(
      "/dispatch?view=board&week=2026-06-29"
    );
    // A colon later in the path is a legal same-origin path, not a scheme.
    expect(safeNext("/loads/a:b")).toBe("/loads/a:b");
  });

  it("rejects absolute and scheme-carrying URLs", () => {
    expect(safeNext("https://evil.com")).toBe("/");
    expect(safeNext("http://evil.com/")).toBe("/");
     
    expect(safeNext("javascript:alert(1)")).toBe("/");
    expect(safeNext("evil.com")).toBe("/");
  });

  it("rejects protocol-relative forms", () => {
    expect(safeNext("//evil.com")).toBe("/");
    expect(safeNext("///evil.com")).toBe("/");
  });

  it("rejects backslash tricks (browsers normalize \\ to /)", () => {
    expect(safeNext("/\\evil.com")).toBe("/");
    expect(safeNext("\\/evil.com")).toBe("/");
    expect(safeNext("\\\\evil.com")).toBe("/");
  });

  it("rejects percent-encoded slash/backslash prefixes", () => {
    expect(safeNext("/%2F%2Fevil.com")).toBe("/");
    expect(safeNext("/%2f%2fevil.com")).toBe("/");
    expect(safeNext("/%5Cevil.com")).toBe("/");
    expect(safeNext("/%5cevil.com")).toBe("/");
  });

  it("rejects control characters (WHATWG strips tab/CR/LF before parsing)", () => {
    expect(safeNext("/\t/evil.com")).toBe("/");
    expect(safeNext("/\n/evil.com")).toBe("/");
    expect(safeNext("/\r/evil.com")).toBe("/");
    expect(safeNext("\t//evil.com")).toBe("/");
  });
});
