import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { creditVerdict, parseCreditLimitMode } from "./credit-limit";

describe("ACC-10 credit verdict", () => {
  it("treats null as no limit and zero as a real no-new-credit limit", () => {
    expect(creditVerdict({
      limitCents: null,
      exposureCents: 90_000,
      newLoadCents: 50_000,
      mode: "block",
    })).toEqual({ verdict: "ok", overByCents: 0 });
    expect(creditVerdict({
      limitCents: 0,
      exposureCents: 0,
      newLoadCents: 1,
      mode: "block",
    })).toEqual({ verdict: "block", overByCents: 1 });
  });

  it("warns without blocking in warn mode and blocks the same cents in block mode", () => {
    const input = { limitCents: 100_000, exposureCents: 90_000, newLoadCents: 50_000 };
    expect(creditVerdict({ ...input, mode: "warn" })).toEqual({
      verdict: "warn",
      overByCents: 40_000,
    });
    expect(creditVerdict({ ...input, mode: "block" })).toEqual({
      verdict: "block",
      overByCents: 40_000,
    });
    expect(creditVerdict({ ...input, mode: "off" })).toEqual({
      verdict: "ok",
      overByCents: 0,
    });
  });

  it("allows a negative measured exposure and rejects unsafe or fractional cents", () => {
    expect(creditVerdict({
      limitCents: 100,
      exposureCents: -50,
      newLoadCents: 100,
      mode: "block",
    })).toEqual({ verdict: "ok", overByCents: 0 });
    for (const value of [Number.NaN, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
      expect(() => creditVerdict({
        limitCents: value,
        exposureCents: 0,
        newLoadCents: 0,
        mode: "warn",
      })).toThrow(RangeError);
    }
  });

  it("defaults missing or poisoned stored mode to warn", () => {
    expect(parseCreditLimitMode(undefined)).toBe("warn");
    expect(parseCreditLimitMode("garbage")).toBe("warn");
    expect(parseCreditLimitMode("block")).toBe("block");
  });

  it("stays a zero-import client/server predicate", () => {
    const source = readFileSync(join(process.cwd(), "src/lib/credit-limit.ts"), "utf8");
    expect(source).not.toMatch(/^import\s/m);
  });
});
