import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * Operational reconciliation scripts run with the same NOBYPASSRLS role as production.
 * A bare tenant query therefore returns an empty book rather than throwing, which makes this
 * class especially easy to reintroduce during a one-off audit edit. Keep the current tools on one
 * org-scoped stable snapshot for both Financials and the shared payer resolver (D-2026-0808-22).
 */
const AUDIT_SCRIPTS = [
  "book-confirmed-payments.mts",
  "reconcile-all-evidence.mts",
  "reconcile-audit.mts",
] as const;

describe("offline payer audits preserve production RLS/resolver parity", () => {
  for (const file of AUDIT_SCRIPTS) {
    it(`${file} scopes Financials and aliases through one Repeatable Read withOrg snapshot`, () => {
      const source = readFileSync(
        fileURLToPath(new URL(`../../../scripts/audit/${file}`, import.meta.url)),
        "utf8"
      );

      expect(source).not.toMatch(/\bprisma\.financials\.findMany\s*\(/);
      expect(source).toContain("const { financials, payerKeys } = await withOrg(");
      expect(source).toContain("await tx.financials.findMany(");
      expect(source).toContain("loadPayerResolution(tx, orgId)");
      expect(source).toContain('{ isolationLevel: "RepeatableRead" }');
    });
  }
});
