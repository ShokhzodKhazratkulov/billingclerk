import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { stripTsComments } from "../../../tests/helpers/strip-ts-comments";

const root = process.cwd();

function functionBody(source: string, name: string): string {
  const start = source.indexOf(`export async function ${name}(`);
  expect(start, `${name} missing`).toBeGreaterThan(-1);
  const signatureEnd = source.indexOf("): Promise", start);
  expect(signatureEnd, `${name} return type missing`).toBeGreaterThan(start);
  const signatureLineEnd = source.indexOf("\n", signatureEnd);
  const brace = source.lastIndexOf("{", signatureLineEnd);
  let depth = 0;
  for (let index = brace; index < source.length; index += 1) {
    if (source[index] === "{") depth += 1;
    if (source[index] === "}") {
      depth -= 1;
      if (depth === 0) return source.slice(brace, index + 1);
    }
  }
  throw new Error(`unterminated ${name}`);
}

describe("accident global lock order (C-57)", () => {
  const write = stripTsComments(
    readFileSync(join(root, "src/lib/accidents/write.ts"), "utf8")
  );
  const seed = stripTsComments(
    readFileSync(join(root, "src/lib/accidents/seed-cargo-claim.ts"), "utf8")
  );
  const claims = stripTsComments(
    readFileSync(join(root, "src/lib/claims/claim.ts"), "utf8")
  );

  it("locks Accident before the seed calls either tree-1 writer", () => {
    const body = functionBody(seed, "seedCargoClaims");
    const lock = body.indexOf("FOR UPDATE");
    expect(lock).toBeGreaterThan(-1);
    expect(lock).toBeLessThan(body.indexOf("createClaim("));
    expect(lock).toBeLessThan(body.indexOf("linkDamages("));
  });

  it("locks each inspection Order before either live-claim read", () => {
    const body = functionBody(seed, "seedCargoClaims");
    const order = body.indexOf("lockInspectionOrder(");
    const read = body.indexOf("findLiveClaimCitingInspection(");
    expect(order).toBeGreaterThan(-1);
    expect(read).toBeGreaterThan(-1);
    expect(order).toBeLessThan(read);
    expect(order).toBeLessThan(body.indexOf("createClaim("));
  });

  it("locks Accident before the compliance writer", () => {
    const body = functionBody(write, "attachPoliceReport");
    expect(body.indexOf("lockAccident(")).toBeLessThan(
      body.indexOf("upsertSlotAndVersion(")
    );
  });

  it("takes the shared Accident lock before Order/Claim locks in claim writers", () => {
    const create = functionBody(claims, "createClaim");
    const update = functionBody(claims, "updateClaimFields");
    expect(create.indexOf("lockLiveAccidentForClaim(")).toBeLessThan(
      create.indexOf("lockInspectionOrder(")
    );
    expect(update.indexOf("lockLiveAccidentForClaim(")).toBeLessThan(
      update.indexOf("lockClaimRow(")
    );
  });

  it("the Accident writer does not take downstream Order/Claim/Settlement locks", () => {
    expect(write).not.toMatch(/lockInspectionOrder\s*\(/);
    expect(write).not.toMatch(/FROM\s+"(?:Order|Claim|Settlement)"[\s\S]*FOR UPDATE/);
  });
});
