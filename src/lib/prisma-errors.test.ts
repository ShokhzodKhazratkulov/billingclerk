import { describe, it, expect } from "vitest";
import { isUniqueViolation, isFkViolation, isCheckViolation, isDeadlockDetected, errorText } from "./prisma-errors";

// The EXACT unmapped error observed live (2026-07-02, DELETE /api/drivers on
// Neon): raw Postgres message, SQLSTATE code — not Prisma's P2003.
const rawPgRestrict = Object.assign(
  new Error(
    'update or delete on table "Driver" violates RESTRICT setting of foreign key constraint "Settlement_driverId_fkey" on table "Settlement"'
  ),
  { code: "23503" }
);

describe("isFkViolation", () => {
  it("matches Prisma's mapped P2003", () => {
    expect(isFkViolation({ code: "P2003", message: "Foreign key constraint violated" })).toBe(true);
  });

  it("matches the raw Postgres SQLSTATE shape observed in prod", () => {
    expect(isFkViolation(rawPgRestrict)).toBe(true);
  });

  it("matches on message text alone when no code survives wrapping", () => {
    expect(
      isFkViolation(new Error('update or delete on table "Driver" violates RESTRICT setting of foreign key constraint "Load_driverId_fkey" on table "Load"'))
    ).toBe(true);
    expect(isFkViolation(new Error('insert violates foreign key constraint "Load_orgId_fkey"'))).toBe(true);
  });

  it("matches a code nested in a cause chain", () => {
    expect(isFkViolation({ message: "wrapped", cause: { code: "23503" } })).toBe(true);
    expect(isFkViolation({ meta: { driverAdapterError: { cause: { code: "23503" } } } })).toBe(true);
  });

  it("matches PostgreSQL 18's 23001 restrict_violation BY CODE, with no message at all (C-66, D-2026-0830-1 — prod is PG 18; PG 16 raised 23503 for the same RESTRICT refusal)", () => {
    // MEASURED on postgres:18-alpine: prisma.driver.deleteMany() refused by
    // RoadsideInspection_orgId_driverId_fkey surfaces a raw pg error with
    // code "23001" and NO P2003 — the typed 409 must not depend on the text.
    expect(isFkViolation({ code: "23001" })).toBe(true);
    expect(isFkViolation({ message: "wrapped", cause: { code: "23001" } })).toBe(true);
    expect(isFkViolation({ meta: { driverAdapterError: { cause: { code: "23001" } } } })).toBe(true);
    expect(
      isFkViolation(Object.assign(new Error('update or delete on table "Driver" violates RESTRICT setting of foreign key constraint "RoadsideInspection_orgId_driverId_fkey" on table "RoadsideInspection"'), { code: "23001" }))
    ).toBe(true);
  });

  it("rejects messages that mention foreign keys without the violation verb", () => {
    // Locks the regex shape: dropping the "violates" verb would make benign
    // messages match and silently convert real 500s into 409s.
    expect(isFkViolation(new Error('column "foreign key" does not exist'))).toBe(false);
    expect(isFkViolation(new Error("the foreign key constraint column is null"))).toBe(false);
  });

  it("rejects unrelated errors", () => {
    expect(isFkViolation(new Error("connection refused"))).toBe(false);
    expect(isFkViolation({ code: "P2028" })).toBe(false);
    expect(isFkViolation({ code: "P2002" })).toBe(false);
    expect(isFkViolation(null)).toBe(false);
    expect(isFkViolation(undefined)).toBe(false);
    expect(isFkViolation("string error")).toBe(false);
  });

  it("survives circular cause chains", () => {
    const a: { cause?: unknown } = {};
    a.cause = a;
    expect(isFkViolation(a)).toBe(false);
  });
});

describe("isUniqueViolation", () => {
  it("matches Prisma's mapped P2002", () => {
    expect(isUniqueViolation({ code: "P2002", meta: { target: ["contentHash"] } })).toBe(true);
  });

  it("matches raw Postgres 23505 / message shapes", () => {
    expect(
      isUniqueViolation(
        Object.assign(new Error('duplicate key value violates unique constraint "Load_orgId_contentHash_key"'), { code: "23505" })
      )
    ).toBe(true);
    expect(isUniqueViolation(new Error('duplicate key value violates unique constraint "Customer_orgId_name_key"'))).toBe(true);
  });

  it("rejects messages that mention unique constraints without the duplicate-key verb", () => {
    expect(isUniqueViolation(new Error('there is a unique constraint "Load_orgId_key" on this table'))).toBe(false);
  });

  it("rejects unrelated errors", () => {
    expect(isUniqueViolation({ code: "P2003" })).toBe(false);
    expect(isUniqueViolation(new Error("timeout"))).toBe(false);
    expect(isUniqueViolation(null)).toBe(false);
  });
});

describe("isCheckViolation", () => {
  it("matches the raw Postgres SQLSTATE 23514 shape", () => {
    expect(
      isCheckViolation(
        Object.assign(
          new Error('new row for relation "ComplianceDoc" violates check constraint "ComplianceDoc_catalog_check"'),
          { code: "23514" }
        )
      )
    ).toBe(true);
  });

  it("matches Prisma's mapped P2004", () => {
    expect(isCheckViolation({ code: "P2004", message: "A constraint failed on the database" })).toBe(true);
  });

  it("matches a P2010 raw-query wrapper only when the nested cause is actually 23514", () => {
    expect(isCheckViolation({ code: "P2010", meta: { driverAdapterError: { cause: { code: "23514" } } } })).toBe(
      true
    );
    expect(isCheckViolation({ code: "P2010", message: "Raw query failed. Code: `23503`" })).toBe(false);
  });

  it("matches on message text alone when no code survives wrapping", () => {
    expect(isCheckViolation(new Error('violates check constraint "ComplianceDocVersion_expiry_required_check"'))).toBe(
      true
    );
  });

  it("rejects unrelated errors", () => {
    expect(isCheckViolation({ code: "P2003" })).toBe(false);
    expect(isCheckViolation({ code: "23505" })).toBe(false);
    expect(isCheckViolation(new Error("timeout"))).toBe(false);
    expect(isCheckViolation(null)).toBe(false);
  });
});

describe("isDeadlockDetected", () => {
  it("matches raw and adapter-wrapped PostgreSQL 40P01 errors", () => {
    expect(isDeadlockDetected({ code: "40P01" })).toBe(true);
    expect(isDeadlockDetected({ meta: { driverAdapterError: { cause: { code: "40P01" } } } })).toBe(true);
    expect(isDeadlockDetected(new Error("deadlock detected"))).toBe(true);
  });

  it("does not turn unrelated transaction failures into a retryable conflict", () => {
    expect(isDeadlockDetected({ code: "40001", message: "serialization failure" })).toBe(false);
    expect(isDeadlockDetected(new Error("connection refused"))).toBe(false);
  });
});

describe("errorText", () => {
  it("aggregates messages across the cause chain for field mapping", () => {
    const text = errorText({
      message: "outer",
      meta: { driverAdapterError: { cause: { originalMessage: 'unique constraint "Load_orgId_contentHash_key"' } } },
    });
    expect(text).toContain("outer");
    expect(text).toContain("contentHash");
  });
});
