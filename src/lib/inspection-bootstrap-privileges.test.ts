import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const recipes = [
  ".github/workflows/ci.yml",
  "README.md",
  "db/rls_app_grants.sql",
  "docs/RLS_ACTIVATION.md",
] as const;
const retainedTables = [
  "PtiSubmissionFence",
  "ExternalInspectionAttestation",
  "PtiPolicyException",
] as const;
const blanketGrant = /GRANT\s+SELECT,\s*INSERT,\s*UPDATE,\s*DELETE\s+ON\s+ALL\s+TABLES\s+IN\s+SCHEMA\s+public\s+TO\s+rls_app\s*;/gi;

describe("inspection evidence privileges after runtime bootstrap", () => {
  it.each(recipes)("%s restores append-only access after every blanket grant", (file) => {
    // Shell recipes quote SQL identifiers; normalize those escapes before
    // checking each independent bootstrap block (CI contains two of them).
    const source = readFileSync(file, "utf8").replaceAll('\\"', '"');
    const grants = [...source.matchAll(blanketGrant)];
    expect(grants.length, `${file} must contain an exercised bootstrap recipe`).toBeGreaterThan(0);
    for (const [index, grant] of grants.entries()) {
      const end = grants[index + 1]?.index ?? source.length;
      const block = source.slice(grant.index + grant[0].length, end);
      const revokes = [...block.matchAll(/REVOKE\s+([^;]+?)\s+ON\s+(?:TABLE\s+)?([^;]+?)\s+FROM\s+rls_app\s*;/gi)];
      for (const table of retainedTables) {
        const privileges = revokes.filter((match) => match[2].includes(`public."${table}"`))
          .flatMap((match) => match[1].toUpperCase().split(/\s*,\s*/));
        expect(privileges, `${file}, bootstrap ${index + 1}, ${table}`).toEqual(
          expect.arrayContaining(["UPDATE", "DELETE", "TRUNCATE"]),
        );
        expect(privileges).not.toEqual(expect.arrayContaining(["SELECT"]));
        expect(privileges).not.toEqual(expect.arrayContaining(["INSERT"]));
        expect(privileges.some((privilege) => privilege.startsWith("ALL"))).toBe(false);
      }
    }
  });

  it.each(recipes)("%s grants exact-token mobile registration after every runtime bootstrap", (file) => {
    const source = readFileSync(file, "utf8").replaceAll('\\"', '"');
    const grants = [...source.matchAll(blanketGrant)];
    expect(grants.length, `${file} must contain an exercised bootstrap recipe`).toBeGreaterThan(0);
    for (const [index, grant] of grants.entries()) {
      const end = grants[index + 1]?.index ?? source.length;
      const block = source.slice(grant.index + grant[0].length, end);
      expect(block, `${file}, bootstrap ${index + 1}, exact mobile token-transfer capability`).toMatch(
        /GRANT\s+EXECUTE\s+ON\s+FUNCTION\s+public\.transfer_mobile_expo_push_token\(\s*TEXT\s*,\s*TEXT\s*,\s*TIMESTAMP\s+WITHOUT\s+TIME\s+ZONE\s*\)\s+TO\s+rls_app\s*;/i,
      );
      expect(block, `${file}, bootstrap ${index + 1}, no broad function capability`).not.toMatch(
        /GRANT\s+(?:EXECUTE|ALL(?:\s+PRIVILEGES)?)\s+ON\s+ALL\s+(?:FUNCTIONS|ROUTINES)\s+IN\s+SCHEMA\s+public\s+TO\s+rls_app/i,
      );
    }
  });

  it.each(recipes)("%s preserves archive-only and ledger retention after every blanket grant", (file) => {
    const source = readFileSync(file, "utf8").replaceAll('\\"', '"');
    const grants = [...source.matchAll(blanketGrant)];
    expect(grants.length).toBeGreaterThan(0);
    const policies = [
      ["InvoicePayment", ["DELETE"]],
      ["RemittanceBatch", ["DELETE"]],
      ["LoadAccessorial", ["DELETE"]],
      ["Factor", ["DELETE"]],
      ["Accident", ["DELETE"]],
      ["AccidentPoliceReport", ["UPDATE", "DELETE"]],
    ] as const;
    for (const [index, grant] of grants.entries()) {
      const block = source.slice(grant.index + grant[0].length, grants[index + 1]?.index ?? source.length);
      const revokes = [...block.matchAll(/REVOKE\s+([^;]+?)\s+ON\s+(?:TABLE\s+)?([^;]+?)\s+FROM\s+rls_app\s*;/gi)];
      for (const [table, required] of policies) {
        const privileges = revokes.filter((match) => match[2].includes(`public."${table}"`))
          .flatMap((match) => match[1].toUpperCase().split(/\s*,\s*/));
        expect(privileges, `${file}, bootstrap ${index + 1}, ${table}`).toEqual(
          expect.arrayContaining([...required]),
        );
        expect(privileges.some((privilege) => ["SELECT", "INSERT"].includes(privilege) || privilege.startsWith("ALL"))).toBe(false);
        if (table !== "AccidentPoliceReport") expect(privileges).not.toContain("UPDATE");
      }
    }
  });
});
