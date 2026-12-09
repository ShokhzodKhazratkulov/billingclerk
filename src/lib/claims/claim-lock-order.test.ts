import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * CLASS GUARD for the claim writers' lock order (C-57, spec §5.0/§8.5).
 * Modeled on src/lib/compliance/compliance-lock-order.test.ts.
 *
 *   Order (lockInspectionOrder — only when an inspection is cited)
 *     → Claim (FOR UPDATE) → ClaimDamageLink / ClaimCost
 *
 * Inside createClaim, `lockInspectionOrder(` precedes the counter bump and
 * the insert (`claim.create(`); inside linkDamages / unlinkDamage /
 * attachRepairInvoice / updateLinkDetails (all through the shared
 * lockClaimForEvidence), `lockInspectionOrder(` precedes the Claim
 * `FOR UPDATE` (taken via lockClaimRow). transitionClaim, updateClaimFields,
 * addClaimCost and voidClaimCost take the Claim lock and NEVER ask for the
 * Order (they cite no evidence) — the ABBA a concurrent void would form.
 *
 * Comment-stripped scan (C-62): the writers' own headers spell these names
 * in English. String/template bodies are preserved — the SQL lives there.
 * The second falsification (§8.5) is the point: `lockInspectionOrder(` in a
 * COMMENT above a body that lacks the call must stay red.
 */
const CLAIM_TS = join(process.cwd(), "src/lib/claims/claim.ts");
const EVIDENCE_TS = join(process.cwd(), "src/lib/claims/claim-evidence.ts");
const COSTS_TS = join(process.cwd(), "src/lib/claims/claim-costs.ts");

function stripComments(source: string): string {
  const out = source.split("");
  let i = 0;
  while (i < source.length) {
    const ch = source[i];
    if (ch === "'" || ch === '"' || ch === "`") {
      i += 1;
      while (i < source.length && source[i] !== ch) {
        if (source[i] === "\\") i += 1;
        i += 1;
      }
      i += 1;
      continue;
    }
    if (ch === "/" && source[i + 1] === "/") {
      while (i < source.length && source[i] !== "\n") out[i++] = " ";
      continue;
    }
    if (ch === "/" && source[i + 1] === "*") {
      const end = source.indexOf("*/", i + 2);
      const stop = end === -1 ? source.length : end + 2;
      while (i < stop) {
        if (source[i] !== "\n") out[i] = " ";
        i += 1;
      }
      continue;
    }
    i += 1;
  }
  return out.join("");
}

function functionBody(code: string, name: string, file: string): string {
  const marker = new RegExp(`(?:export )?async function ${name}\\(`);
  const m = marker.exec(code);
  expect(m, `${name} not found in ${file}`).not.toBeNull();
  // Skip the parameter list (paren-balanced), then the return type: the body
  // brace is the first "{" at ANGLE depth 0 after the params' ")" — a return
  // type like Promise<ClaimResult<{ claim: Claim }>> carries braces of its own.
  let i = code.indexOf("(", m!.index);
  let paren = 0;
  for (; i < code.length; i += 1) {
    if (code[i] === "(") paren += 1;
    if (code[i] === ")") {
      paren -= 1;
      if (paren === 0) break;
    }
  }
  let angle = 0;
  let braceStart = -1;
  for (i += 1; i < code.length; i += 1) {
    if (code[i] === "<") angle += 1;
    else if (code[i] === ">") angle -= 1;
    else if (code[i] === "{" && angle === 0) {
      braceStart = i;
      break;
    }
  }
  expect(braceStart, `${name} body brace not found`).toBeGreaterThan(-1);
  let depth = 0;
  i = braceStart;
  for (; i < code.length; i += 1) {
    if (code[i] === "{") depth += 1;
    if (code[i] === "}") {
      depth -= 1;
      if (depth === 0) break;
    }
  }
  return code.slice(braceStart, i + 1);
}

describe("claim writers — lock order (C-57)", () => {
  const claim = stripComments(readFileSync(CLAIM_TS, "utf8"));
  const evidence = stripComments(readFileSync(EVIDENCE_TS, "utf8"));
  const costs = stripComments(readFileSync(COSTS_TS, "utf8"));

  it("createClaim takes the Order lock before the counter bump and the insert", () => {
    const body = functionBody(claim, "createClaim", "claim.ts");
    const lock = body.search(/lockInspectionOrder\(/);
    const counter = body.search(/allocateClaimNumber\(/);
    const insert = body.search(/claim\.create\(/);
    expect(lock, "lockInspectionOrder not found").toBeGreaterThan(-1);
    expect(counter, "allocateClaimNumber not found").toBeGreaterThan(-1);
    expect(insert, "claim.create not found").toBeGreaterThan(-1);
    expect(lock).toBeLessThan(counter);
    expect(counter).toBeLessThan(insert);
    expect(body).not.toMatch(/FOR UPDATE/);
  });

  it("lockClaimRow is the one Claim FOR UPDATE, and it lives in claim.ts", () => {
    const body = functionBody(claim, "lockClaimRow", "claim.ts");
    expect(body).toMatch(/FOR UPDATE/);
    expect((claim.match(/FOR UPDATE/g) ?? []).length).toBe(1);
    expect(evidence).not.toMatch(/FOR UPDATE/);
    expect(costs).not.toMatch(/FOR UPDATE/);
  });

  it("the shared evidence lock takes the Order BEFORE the Claim row, and every evidence writer goes through it", () => {
    const body = functionBody(evidence, "lockClaimForEvidence", "claim-evidence.ts");
    const order = body.indexOf("lockInspectionOrder(");
    const claimLock = body.indexOf("lockClaimRow(");
    expect(order, "lockInspectionOrder not found").toBeGreaterThan(-1);
    expect(claimLock, "lockClaimRow not found").toBeGreaterThan(-1);
    expect(order).toBeLessThan(claimLock);
    for (const name of ["linkDamages", "unlinkDamage", "attachRepairInvoice", "updateLinkDetails"]) {
      const writer = functionBody(evidence, name, "claim-evidence.ts");
      expect(writer, `${name} must lock through lockClaimForEvidence`).toContain("lockClaimForEvidence(");
      expect(writer, `${name} must not take the Order lock itself`).not.toContain("lockInspectionOrder(");
      expect(writer, `${name} must not lock the Claim row before the Order`).not.toContain("lockClaimRow(");
    }
    // Exactly one Order lock in the whole evidence module (the shared helper).
    expect((evidence.match(/lockInspectionOrder\(/g) ?? []).length).toBe(1);
  });

  it("transitionClaim / updateClaimFields / addClaimCost / voidClaimCost lock the Claim and NEVER ask for the Order", () => {
    for (const [code, name] of [
      [claim, "transitionClaim"],
      [claim, "updateClaimFields"],
      [costs, "addClaimCost"],
      [costs, "voidClaimCost"],
    ] as const) {
      const body = functionBody(code, name, "");
      expect(body, `${name} must lock the Claim row`).toMatch(/lockClaimRow\(|lockEditable\(/);
      expect(body, `${name} must not take the Order lock`).not.toContain("lockInspectionOrder(");
    }
    expect(costs).not.toContain("lockInspectionOrder(");
  });
});
