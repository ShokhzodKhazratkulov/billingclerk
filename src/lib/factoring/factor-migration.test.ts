import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { stripSqlComments } from "@/lib/sql-comment-strip";

const migration = stripSqlComments(readFileSync(
  join(process.cwd(), "prisma/migrations/20260901170000_acc5_factoring/migration.sql"),
  "utf8",
)).replace(/\s+/g, " ");
const schema = readFileSync(join(process.cwd(), "prisma/schema.prisma"), "utf8");

describe("ACC-5 factoring migration contract", () => {
  it("uses a partial active-name unique and tenant-composite assignment FK", () => {
    expect(migration).toContain(
      'CREATE UNIQUE INDEX "Factor_orgId_name_active_key" ON public."Factor"("orgId", "name") WHERE "archivedAt" IS NULL',
    );
    expect(migration).toContain(
      'FOREIGN KEY ("orgId", "assignedFactorId") REFERENCES public."Factor"("orgId", "id") ON DELETE RESTRICT',
    );
  });

  it("bounds both percentages, forces RLS, and removes runtime delete authority", () => {
    expect(migration).toMatch(/"advanceRatePercent" >= 0 AND "advanceRatePercent" <= 100/);
    expect(migration).toMatch(/"feePercent" >= 0 AND "feePercent" <= 100/);
    expect(migration).toContain('ALTER TABLE public."Factor" FORCE ROW LEVEL SECURITY');
    expect(migration).toContain('CREATE POLICY tenant_isolation ON public."Factor"');
    expect(migration).toContain('GRANT SELECT, INSERT, UPDATE ON public."Factor" TO rls_app');
    expect(migration).toContain('REVOKE DELETE ON public."Factor" FROM rls_app');
  });

  it("introduces no factor money ledger or cents columns", () => {
    const start = schema.indexOf("model Factor {");
    const factorModel = schema.slice(start, schema.indexOf("\n}\n", start) + 3);
    expect(factorModel).not.toMatch(/\w+Cents\s/);
    expect(schema).not.toContain("model FactoredInvoice");
  });
});
