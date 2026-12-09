import { describe, expect, it } from "vitest";
import { stripSqlComments } from "./sql-comment-strip";

describe("stripSqlComments", () => {
  it("removes a line comment", () => {
    expect(stripSqlComments("SELECT 1; -- a comment\nSELECT 2;")).toBe(
      "SELECT 1; \nSELECT 2;"
    );
  });

  it("removes a block comment, including across newlines", () => {
    expect(stripSqlComments("A /* multi\nline */ B")).toBe("A  B");
  });

  it("does NOT treat a ';' inside a line comment as meaningful (it is gone entirely)", () => {
    const sql = "CHECK (x); -- note: a semicolon; right here\nCOMMIT;";
    expect(stripSqlComments(sql)).toBe("CHECK (x); \nCOMMIT;");
  });

  it("does NOT strip '--' or '/*' inside a single-quoted string literal — the exact house RAISE EXCEPTION idiom", () => {
    const sql =
      "RAISE EXCEPTION 'DriverDocument still holds rows: a rollback-window write landed -- migrate them to ComplianceDoc/ComplianceDocVersion before dropping' USING ERRCODE = 'P0001';";
    expect(stripSqlComments(sql)).toBe(sql);
  });

  it("handles an escaped '' quote inside a string without ending the string early", () => {
    const sql = "RAISE EXCEPTION 'the driver''s CDL -- not a comment';";
    expect(stripSqlComments(sql)).toBe(sql);
  });

  it("a semicolon inside a CHECK-body line comment does not truncate the parse — the exact lockstep-test bug this module fixes", () => {
    const sql =
      "CHECK (\n  -- ── Driver (21) — NRCME moves to 'Filing' in this migration; 'Other' too\n  ('Driver', 'NRCME', 'Filing')\n);";
    const stripped = stripSqlComments(sql);
    const end = stripped.indexOf(";");
    expect(stripped.slice(0, end)).toContain("('Driver', 'NRCME', 'Filing')");
  });
});
