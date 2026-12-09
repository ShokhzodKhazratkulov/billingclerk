import { describe, it, expect } from "vitest";
import { uniqueViolationField } from "./unique-violation";

// The exact P2002 shape Prisma 7 + the pg driver-adapter produces (captured
// live from Neon). Guards against the regression where meta.target was empty
// and the message fell back to a generic "value".
const pgAdapterP2002 = (constraintName: string, fields: string[]) => ({
  code: "P2002",
  meta: {
    modelName: "Load",
    driverAdapterError: {
      name: "DriverAdapterError",
      cause: {
        originalCode: "23505",
        originalMessage: `duplicate key value violates unique constraint "${constraintName}"`,
        kind: "UniqueConstraintViolation",
        constraint: { fields },
      },
    },
  },
});

describe("uniqueViolationField", () => {
  it("identifies loadNumber from the pg-adapter shape", () => {
    const e = pgAdapterP2002("Load_orgId_loadNumber_key", ['"orgId"', '"loadNumber"']);
    expect(uniqueViolationField(e)).toBe("load number");
  });
  it("identifies contentHash (same-file re-upload) as a document dup", () => {
    const e = pgAdapterP2002("Load_orgId_contentHash_key", ['"orgId"', '"contentHash"']);
    expect(uniqueViolationField(e)).toBe("document");
  });
  it("identifies invoiceNumber from the pg-adapter shape", () => {
    const e = pgAdapterP2002("Financials_orgId_invoiceNumber_key", ['"orgId"', '"invoiceNumber"']);
    expect(uniqueViolationField(e)).toBe("invoice number");
  });
  it("still works with the classic meta.target array shape", () => {
    expect(uniqueViolationField({ code: "P2002", meta: { target: ["orgId", "loadNumber"] } })).toBe("load number");
  });
  it("returns 'value' for an unknown unique field", () => {
    expect(uniqueViolationField(pgAdapterP2002("Some_other_key", ['"foo"']))).toBe("value");
  });
  it("returns null for a non-P2002 error", () => {
    expect(uniqueViolationField({ code: "P2025" })).toBeNull();
    expect(uniqueViolationField(new Error("boom"))).toBeNull();
  });
});
