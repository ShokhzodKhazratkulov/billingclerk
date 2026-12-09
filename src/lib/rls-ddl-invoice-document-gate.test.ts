import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { INVOICE_DOC_CODES } from "./invoice-gate";

const SQL = readFileSync(
  "prisma/migrations/20260901100000_acc2_invoice_document_gate/migration.sql",
  "utf8"
);

describe("ACC-2 invoice-document migration contract", () => {
  it("adds a non-null empty-array default and DB-validates the closed vocabulary", () => {
    expect(SQL).toContain('ADD COLUMN "requiredInvoiceDocs" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[]');
    const check = SQL.match(/"requiredInvoiceDocs" <@ ARRAY\[([\s\S]*?)\]::TEXT\[\]/)?.[1] ?? "";
    const sqlCodes = [...check.matchAll(/'([^']+)'/g)].map((match) => match[1]);
    expect(sqlCodes.sort()).toEqual([...INVOICE_DOC_CODES].sort());
  });

  it("seeds only org_default, counts touched customers, and leaves other tenants unchanged", () => {
    expect(SQL).toContain("WHERE \"orgId\" = 'org_default'");
    expect(SQL).toContain("GET DIAGNOSTICS touched = ROW_COUNT");
    expect(SQL).toContain("RAISE NOTICE 'ACC-2 seeded signed-bol for % org_default customers'");
    expect(SQL).toContain("ON CONFLICT (\"orgId\", key) DO NOTHING");
  });
});
