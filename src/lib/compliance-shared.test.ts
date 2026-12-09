import { describe, expect, it } from "vitest";
import { complianceAttentionTone, rowExpiryState } from "./compliance-shared";

describe("compliance presentation", () => {
  it("uses danger when any compliance item is expired", () => {
    expect(complianceAttentionTone([{ daysLeft: 4 }, { daysLeft: -1 }])).toBe("danger");
  });

  it("uses warning for upcoming items and no accent for an empty queue", () => {
    expect(complianceAttentionTone([{ daysLeft: 30 }])).toBe("warning");
    expect(complianceAttentionTone([])).toBeUndefined();
  });

  it("rowExpiryState colours against the row's OWN due flag, never the flat 30-day constant (§10, C-31)", () => {
    expect(rowExpiryState(-1, false)).toBe("expired"); // expired always wins, regardless of due
    expect(rowExpiryState(50, true)).toBe("expiring"); // due at a 60-day lead, well past the flat 30
    expect(rowExpiryState(20, false)).toBe("ok"); // inside the flat 30-day window but NOT due at this row's own (smaller) lead
    expect(rowExpiryState(0, true)).toBe("expiring");
  });
});
