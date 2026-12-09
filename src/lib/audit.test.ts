import { describe, it, expect } from "vitest";
import { moneyEditChanges, maskSecrets } from "./audit";

/**
 * moneyEditChanges — the D2 money-edit audit diff builder. Records ONLY the
 * fields that actually changed (a minimal {before,after}), so a status-only edit
 * emits nothing here (caller keeps its lean shape) while a real gross/pay/paid/
 * status/driver change produces a precise trail. Pure — money values are the
 * caller's canonical CENTS; this only diffs, never converts.
 */
describe("moneyEditChanges", () => {
  it("returns null when nothing changed (byte-identical before/after)", () => {
    const same = { grossRate: 200000, driverPay: 40000, invoiceStatus: "Sent", driverId: "d1" };
    expect(moneyEditChanges(same, { ...same })).toBeNull();
  });

  it("returns ONLY the changed keys, dropping unchanged ones", () => {
    const before = { grossRate: 200000, driverPay: 40000, netProfit: 160000, invoiceStatus: "Sent", driverId: "d1" };
    const after = { grossRate: 20000, driverPay: 40000, netProfit: -20000, invoiceStatus: "Sent", driverId: "d1" };
    const diff = moneyEditChanges(before, after);
    expect(diff).not.toBeNull();
    // gross + netProfit changed; driverPay/invoiceStatus/driverId did not.
    expect(Object.keys(diff!.after).sort()).toEqual(["grossRate", "netProfit"]);
    expect(diff!.before).toEqual({ grossRate: 200000, netProfit: 160000 });
    expect(diff!.after).toEqual({ grossRate: 20000, netProfit: -20000 });
  });

  it("captures a status-only invoiceStatus flip", () => {
    const diff = moneyEditChanges({ invoiceStatus: "Sent" }, { invoiceStatus: "Paid" });
    expect(diff).toEqual({ before: { invoiceStatus: "Sent" }, after: { invoiceStatus: "Paid" } });
  });

  it("treats a value → null (clear) as a change, and null → value (set) as a change", () => {
    const cleared = moneyEditChanges({ paidAmountCents: 200000 }, { paidAmountCents: null });
    expect(cleared).toEqual({ before: { paidAmountCents: 200000 }, after: { paidAmountCents: null } });

    const set = moneyEditChanges({ driverId: null }, { driverId: "d2" });
    expect(set).toEqual({ before: { driverId: null }, after: { driverId: "d2" } });
  });

  it("normalizes an absent key on one side to null in the diff (union of keys)", () => {
    // 'after' introduces paidAmountCents that 'before' lacked → set from null.
    const diff = moneyEditChanges({ grossRate: 100 }, { grossRate: 100, paidAmountCents: 100 });
    expect(diff).toEqual({ before: { paidAmountCents: null }, after: { paidAmountCents: 100 } });
  });

  it("does NOT confuse 0 with null (a real $0 is a value, not absent — C-5)", () => {
    const diff = moneyEditChanges({ paidAmountCents: null }, { paidAmountCents: 0 });
    expect(diff).toEqual({ before: { paidAmountCents: null }, after: { paidAmountCents: 0 } });
  });

  it("returns null for two empty objects", () => {
    expect(moneyEditChanges({}, {})).toBeNull();
  });
});

/** maskSecrets is used by logAction to scrub the changes blob before persist —
 *  a quick pin that a money diff passes through untouched (no secret-looking keys)
 *  while a token-bearing object is redacted. */
describe("maskSecrets (money diff is not scrubbed)", () => {
  it("leaves a money before/after blob intact", () => {
    const blob = { before: { grossRate: 200000 }, after: { grossRate: 20000 } };
    expect(maskSecrets(blob)).toEqual(blob);
  });

  it("redacts a secret-looking key", () => {
    const out = maskSecrets({ apiKey: "sk-live-xyz", grossRate: 100 }) as Record<string, unknown>;
    expect(out.apiKey).toBe("***redacted***");
    expect(out.grossRate).toBe(100);
  });

  it("keeps a date a date, so the persisted JSON carries it instead of {} (D-2026-0910-40)", () => {
    const paidDate = new Date("2026-08-19T00:00:00.000Z");
    const blob = { before: { paidDate: null }, after: { paidDate, invoiceStatus: "Paid" } };
    expect(maskSecrets(blob)).toEqual(blob);
    expect(JSON.parse(JSON.stringify(maskSecrets(blob)))).toEqual({
      before: { paidDate: null },
      after: { paidDate: "2026-08-19T00:00:00.000Z", invoiceStatus: "Paid" },
    });
  });
});
