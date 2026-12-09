/**
 * payment-view.test.ts
 * Tests the pure view helpers. Key cases:
 *   - The 9688+312 example from WAVE_C_ACC1_ARCHITECTURE.md.
 *   - Reversal leaves $9,688.00 open (not $10,312 and not zero).
 *   - Null semantics: both caches null => null balance.
 *   - Zero-import property (C-8).
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import * as path from "node:path";
import {
  invoiceOpenBalanceCents,
  invoiceArBalanceCents,
  directionLabel,
  shortPayReasonLabel,
} from "@/lib/payments/payment-view";

describe("invoiceOpenBalanceCents -- architecture example (B-2)", () => {
  const GROSS = 1_000_000; // $10,000.00 in cents
  const RECEIPT = 968_800;  // $9,688.00
  const SHORTPAY = 31_200;  // $312.00

  it("receipt + shortpay closes the invoice to $0 open balance", () => {
    expect(invoiceOpenBalanceCents(GROSS, RECEIPT, SHORTPAY)).toBe(0);
  });

  it("reversing the receipt leaves $9,688 open -- write-off stays active", () => {
    // Architecture: reversing the receipt leaves the $312 shortpay active.
    // open balance = 1000000 - 0 - 31200 = 968800 ($9,688.00), not $10,312 and not zero.
    expect(invoiceOpenBalanceCents(GROSS, 0, SHORTPAY)).toBe(968_800);
  });

  it("reversing the shortpay leaves $312 open -- receipt stays active", () => {
    expect(invoiceOpenBalanceCents(GROSS, RECEIPT, 0)).toBe(31_200);
  });

  it("receipt only (no write-off coded yet) leaves $312 open", () => {
    // Legacy partial: only receipt cache, writeOff null coerces to 0.
    expect(invoiceOpenBalanceCents(GROSS, RECEIPT, null)).toBe(31_200);
  });
});

describe("invoiceOpenBalanceCents -- null semantics", () => {
  it("both caches null => null (no ledger measurement)", () => {
    expect(invoiceOpenBalanceCents(1_000_000, null, null)).toBeNull();
  });

  it("paid non-null + writeOff null => uses paid only", () => {
    expect(invoiceOpenBalanceCents(1_000_000, 500_000, null)).toBe(500_000);
  });

  it("paid null + writeOff non-null => uses writeOff only", () => {
    expect(invoiceOpenBalanceCents(1_000_000, null, 100_000)).toBe(900_000);
  });

  it("overpayment returns a negative balance (not clamped)", () => {
    expect(invoiceOpenBalanceCents(1_000_000, 1_100_000, 0)).toBe(-100_000);
  });

  it("zero paid and zero writeOff with both non-null returns gross as open", () => {
    expect(invoiceOpenBalanceCents(1_000_000, 0, 0)).toBe(1_000_000);
  });
});

describe("invoiceArBalanceCents -- collectible AR semantics", () => {
  it("uses face value only when both derived caches are unknown", () => {
    expect(invoiceArBalanceCents(1_000_000, null, null)).toBe(1_000_000);
  });

  it("subtracts both measured receipts and approved write-offs", () => {
    expect(invoiceArBalanceCents(1_000_000, 600_000, 25_000)).toBe(375_000);
  });

  it("includes approved accessorials in both unknown and measured balances", () => {
    expect(invoiceArBalanceCents(100_000, null, null, 25_000)).toBe(125_000);
    expect(invoiceArBalanceCents(100_000, 90_000, 0, 25_000)).toBe(35_000);
  });
});

describe("directionLabel", () => {
  it("receipt => Payment received", () => {
    expect(directionLabel("receipt")).toBe("Payment received");
  });
  it("shortpay => Short-pay write-off", () => {
    expect(directionLabel("shortpay")).toBe("Short-pay write-off");
  });
  it("adjustment => Adjustment write-off", () => {
    expect(directionLabel("adjustment")).toBe("Adjustment write-off");
  });
  it("reversal => Reversal (audit)", () => {
    expect(directionLabel("reversal")).toBe("Reversal (audit)");
  });
});

describe("shortPayReasonLabel", () => {
  it("damage-chargeback => Damage chargeback", () => {
    expect(shortPayReasonLabel("damage-chargeback")).toBe("Damage chargeback");
  });
  it("unknown code is returned as-is", () => {
    expect(shortPayReasonLabel("mystery-code")).toBe("mystery-code");
  });
});

describe("payment-view -- zero-server-import property (C-8)", () => {
  it("payment-view.ts only imports from money.ts and payment-vocabulary.ts", () => {
    const source = readFileSync(
      path.join(process.cwd(), "src/lib/payments/payment-view.ts"),
      "utf8"
    );
    // Extract all from "..." targets to check import sources.
    const fromMatches = Array.from(source.matchAll(/from\s+["']([^"']+)["']/g));
    for (const m of fromMatches) {
      const target = m[1];
      const isAllowed =
        target === "@/lib/money" ||
        target === "@/lib/payments/payment-vocabulary";
      expect(isAllowed, "Unexpected import target in payment-view.ts: " + target).toBe(true);
    }
    // There must be at least one import (money.ts is required for openBalanceCents).
    expect(fromMatches.length).toBeGreaterThan(0);
  });
});
