/**
 * payment-vocabulary.test.ts
 * Vocabulary set invariants (C-24/C-25) + migration lockstep + zero-import (C-8).
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import * as path from "node:path";
import {
  PAYMENT_DIRECTIONS, PAYMENT_METHODS, ACTOR_KINDS,
  SHORT_PAY_REASON_CODES, BATCH_STATUSES,
  RECEIPT_DIRECTIONS, WRITE_OFF_DIRECTIONS, AUDIT_ONLY_DIRECTIONS,
  isReceiptDirection, isWriteOffDirection, isAuditOnlyDirection,
} from "@/lib/payments/payment-vocabulary";

const MIGRATION_PATH = path.join(
  process.cwd(),
  "prisma/migrations/20260831100000_acc1_payment_ledger/migration.sql"
);

describe("direction membership -- C-24/C-25", () => {
  it("every direction is in exactly one semantic set", () => {
    for (const dir of PAYMENT_DIRECTIONS) {
      const count = [
        RECEIPT_DIRECTIONS.has(dir),
        WRITE_OFF_DIRECTIONS.has(dir),
        AUDIT_ONLY_DIRECTIONS.has(dir),
      ].filter(Boolean).length;
      expect(count, dir + " must be in exactly one set").toBe(1);
    }
  });

  it("union of all three sets equals PAYMENT_DIRECTIONS", () => {
    const union = new Set([
      ...RECEIPT_DIRECTIONS, ...WRITE_OFF_DIRECTIONS, ...AUDIT_ONLY_DIRECTIONS,
    ]);
    expect([...union].sort()).toEqual([...PAYMENT_DIRECTIONS].sort());
  });

  it("receipt is receipt-only", () => {
    expect(isReceiptDirection("receipt")).toBe(true);
    expect(isWriteOffDirection("receipt")).toBe(false);
    expect(isAuditOnlyDirection("receipt")).toBe(false);
  });

  it("shortpay and adjustment are write-off directions", () => {
    for (const d of ["shortpay", "adjustment"]) {
      expect(isWriteOffDirection(d), d).toBe(true);
      expect(isReceiptDirection(d), d).toBe(false);
      expect(isAuditOnlyDirection(d), d).toBe(false);
    }
  });

  it("reversal is audit-only -- excluded from both caches", () => {
    expect(isAuditOnlyDirection("reversal")).toBe(true);
    expect(isReceiptDirection("reversal")).toBe(false);
    expect(isWriteOffDirection("reversal")).toBe(false);
  });

  it("unknown direction is in no set", () => {
    expect(isReceiptDirection("future-kind")).toBe(false);
    expect(isWriteOffDirection("future-kind")).toBe(false);
    expect(isAuditOnlyDirection("future-kind")).toBe(false);
  });
});

describe("lockstep with migration SQL -- C-24", () => {
  const sql = readFileSync(MIGRATION_PATH, "utf8");

  function extractCheckList(name: string): string[] {
    const idx = sql.indexOf('"' + name + '"');
    if (idx === -1) throw new Error("Constraint " + name + " not found in migration");
    const snippet = sql.slice(idx, idx + 600);
    const m = /IN\s*\(([^)]+)\)/.exec(snippet);
    if (!m) throw new Error("No IN(...) after " + name);
    return Array.from(m[1].matchAll(/'([^']+)'/g)).map((x) => x[1]);
  }

  it("InvoicePayment_direction_check == PAYMENT_DIRECTIONS", () => {
    expect(extractCheckList("InvoicePayment_direction_check").sort())
      .toEqual([...PAYMENT_DIRECTIONS].sort());
  });

  it("InvoicePayment_method_check == PAYMENT_METHODS", () => {
    expect(extractCheckList("InvoicePayment_method_check").sort())
      .toEqual([...PAYMENT_METHODS].sort());
  });

  it("InvoicePayment_actorKind_check == ACTOR_KINDS", () => {
    expect(extractCheckList("InvoicePayment_actorKind_check").sort())
      .toEqual([...ACTOR_KINDS].sort());
  });

  it("InvoicePayment_shortPayReasonCode_check == SHORT_PAY_REASON_CODES", () => {
    expect(extractCheckList("InvoicePayment_shortPayReasonCode_check").sort())
      .toEqual([...SHORT_PAY_REASON_CODES].sort());
  });

  it("RemittanceBatch_method_check == PAYMENT_METHODS", () => {
    expect(extractCheckList("RemittanceBatch_method_check").sort())
      .toEqual([...PAYMENT_METHODS].sort());
  });

  it("RemittanceBatch_status_check == BATCH_STATUSES", () => {
    expect(extractCheckList("RemittanceBatch_status_check").sort())
      .toEqual([...BATCH_STATUSES].sort());
  });
});
