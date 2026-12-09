import { describe, expect, it } from "vitest";
import { deleteLoadBlockedMessage } from "./delete-load-blockers";

describe("deleteLoadBlockedMessage", () => {
  it("names the actual operational blockers instead of claiming money evidence", () => {
    expect(
      deleteLoadBlockedMessage({
        invoice: false,
        settlement: false,
        inspections: 1,
        checkins: 1,
        documents: 0,
        dunningEvents: 0,
        claims: 0,
        accidents: 0,
      })
    ).toBe(
      "This load cannot be deleted because it has 1 inspection, 1 check-in. Remove test records first; financial or operational history must be preserved."
    );
  });

  it("pluralizes and includes money/legal blockers when they really exist", () => {
    expect(
      deleteLoadBlockedMessage({
        invoice: true,
        settlement: true,
        inspections: 2,
        checkins: 3,
        documents: 4,
        dunningEvents: 2,
        claims: 0,
        accidents: 0,
      })
    ).toContain(
      "invoice or payment history, settlement history, 2 inspections, 3 check-ins, 4 evidence documents, 2 collection events"
    );
  });
  it("names claims (SAF-4a) — ANY status, because the Load/Vehicle RESTRICT FKs are status-blind", () => {
    expect(
      deleteLoadBlockedMessage({ invoice: false, settlement: false, inspections: 0, checkins: 0, documents: 0, dunningEvents: 0, claims: 1, accidents: 0 })
    ).toContain("has 1 claim.");
    expect(
      deleteLoadBlockedMessage({ invoice: false, settlement: false, inspections: 1, checkins: 0, documents: 0, dunningEvents: 0, claims: 2, accidents: 0 })
    ).toContain("1 inspection, 2 claims");
  });

  it("names accident register history in singular and plural (SAF-6)", () => {
    const base = { invoice: false, settlement: false, inspections: 0, checkins: 0, documents: 0, dunningEvents: 0, claims: 0 };
    expect(deleteLoadBlockedMessage({ ...base, accidents: 1 })).toContain("has 1 accident record.");
    expect(deleteLoadBlockedMessage({ ...base, accidents: 2 })).toContain("has 2 accident records.");
  });
});
