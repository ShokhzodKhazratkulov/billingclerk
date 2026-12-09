import { describe, expect, it } from "vitest";
import { derivePolicyStatus, expiryPhrase, policyNeedsAttention } from "./derive";

const NOW = new Date("2026-09-07T12:00:00.000Z");
const p = (effectiveOn: string, expiresOn: string, cancelledOn: string | null = null) => ({ effectiveOn, expiresOn, cancelledOn });

describe("derivePolicyStatus — from dates and the resolved lead days only", () => {
  it("active / expiring-soon / expired by the lead-days boundary", () => {
    expect(derivePolicyStatus(p("2026-01-01", "2027-01-01"), 30, NOW)).toEqual({ state: "active", daysLeft: 116 });
    expect(derivePolicyStatus(p("2026-01-01", "2026-10-07"), 30, NOW)).toEqual({ state: "expiring-soon", daysLeft: 30 });
    expect(derivePolicyStatus(p("2026-01-01", "2026-10-08"), 30, NOW)).toEqual({ state: "active", daysLeft: 31 });
    expect(derivePolicyStatus(p("2026-01-01", "2026-09-07"), 30, NOW)).toEqual({ state: "expiring-soon", daysLeft: 0 });
    expect(derivePolicyStatus(p("2026-01-01", "2026-09-06"), 30, NOW)).toEqual({ state: "expired", daysLeft: -1 });
  });
  it("a different org lead-days threshold moves the boundary (one authority, C-31)", () => {
    expect(derivePolicyStatus(p("2026-01-01", "2026-10-07"), 15, NOW).state).toBe("active");
    expect(derivePolicyStatus(p("2026-01-01", "2026-10-07"), 45, NOW).state).toBe("expiring-soon");
  });
  it("cancelled wins over everything; a future term is 'future' even when it would be expiring", () => {
    expect(derivePolicyStatus(p("2026-01-01", "2026-01-02", "2026-01-01"), 30, NOW)).toEqual({ state: "cancelled", daysLeft: null });
    expect(derivePolicyStatus(p("2026-09-08", "2026-09-20"), 30, NOW)).toEqual({ state: "future", daysLeft: 13 });
  });
  it("attention + phrases", () => {
    expect(policyNeedsAttention({ state: "expired", daysLeft: -3 })).toBe(true);
    expect(policyNeedsAttention({ state: "expiring-soon", daysLeft: 3 })).toBe(true);
    expect(policyNeedsAttention({ state: "active", daysLeft: 300 })).toBe(false);
    expect(policyNeedsAttention({ state: "cancelled", daysLeft: null })).toBe(false);
    expect(expiryPhrase({ state: "expired", daysLeft: -1 })).toBe("Expired 1 day ago");
    expect(expiryPhrase({ state: "expiring-soon", daysLeft: 0 })).toBe("Expires today");
    expect(expiryPhrase({ state: "active", daysLeft: 1 })).toBe("1 day left");
    expect(expiryPhrase({ state: "cancelled", daysLeft: null })).toBe("Cancelled");
  });
});
