import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { stripTsComments } from "../../../tests/helpers/strip-ts-comments";

const seed = stripTsComments(
  readFileSync(
    join(process.cwd(), "src/lib/accidents/seed-cargo-claim.ts"),
    "utf8"
  )
);

describe("cargo-claim seed uses tree-1 single writers (C-17)", () => {
  it("imports and calls both sanctioned writers", () => {
    expect(seed).toMatch(/from\s+"@\/lib\/claims\/claim"/);
    expect(seed).toMatch(/from\s+"@\/lib\/claims\/claim-evidence"/);
    expect((seed.match(/\bcreateClaim\s*\(/g) ?? []).length).toBeGreaterThan(0);
    expect((seed.match(/\blinkDamages\s*\(/g) ?? []).length).toBeGreaterThan(0);
  });

  it("contains no direct Claim, link, cost, or settlement write", () => {
    expect(seed).not.toMatch(/\b(?:claim|claimDamageLink|claimCost)\s*\.\s*(?:create|update|upsert|delete)/);
    expect(seed).not.toMatch(/(?:INSERT\s+INTO|UPDATE|DELETE\s+FROM)\s+"(?:Claim|ClaimDamageLink|ClaimCost)"/i);
    expect(seed).not.toMatch(/settlement-(?:assembly|kinds)|\/settlements\//);
    expect(seed).not.toContain("claimCents");
  });
});
