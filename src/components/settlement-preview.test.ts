import { describe, expect, it } from "vitest";
import { settlementLoadCount, type Line } from "./settlement-preview";

const line = (overrides: Partial<Line>): Line => ({
  kind: "load",
  loadId: "load-1",
  label: "Load 1",
  amountCents: 10_000,
  ...overrides,
});

describe("settlementLoadCount", () => {
  it("counts load-pay rows without inflating the count for deductions or COD/claim rows", () => {
    expect(settlementLoadCount([
      line({ loadId: "load-1" }),
      line({ loadId: "load-2" }),
      line({ kind: "deduction", loadId: null, sourceType: "manual" }),
      line({ kind: "cod-collected", loadId: "load-1", sourceType: "cod" }),
      line({ kind: "deduction", loadId: "load-2", sourceType: "claim" }),
    ])).toBe(2);
  });

  it("does not count a malformed load line without a load id", () => {
    expect(settlementLoadCount([line({ loadId: null })])).toBe(0);
  });
});
