/**
 * effectiveRevenueDate (P-C.2) — the shared revenue-date rule. deliveryDate when
 * present, else createdAt. Extracted so the dashboard chart + the P&L summary
 * can't drift; this pins the rule.
 */
import { describe, it, expect } from "vitest";
import { effectiveRevenueDate } from "./revenue-date";

describe("effectiveRevenueDate", () => {
  const delivered = new Date("2026-01-15T00:00:00Z");
  const created = new Date("2025-12-01T00:00:00Z");

  it("returns deliveryDate when present", () => {
    expect(effectiveRevenueDate(delivered, created)).toBe(delivered);
  });
  it("falls back to createdAt when deliveryDate is null", () => {
    expect(effectiveRevenueDate(null, created)).toBe(created);
  });
  it("falls back to createdAt when deliveryDate is undefined", () => {
    expect(effectiveRevenueDate(undefined, created)).toBe(created);
  });
});
