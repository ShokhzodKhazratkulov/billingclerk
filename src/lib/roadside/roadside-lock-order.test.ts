import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { stripTsComments } from "../../../tests/helpers/strip-ts-comments";

/**
 * CLASS GUARD for the roadside writer's lock order (C-57, ARCH-SPEC-tree2
 * §8.7), the compliance-lock-order.test.ts shape. Inside EACH of
 * addViolation / updateViolation / removeViolation (brace-counted bodies):
 * `lockInspection(` < `tx.roadsideViolation.` < `recomputeRollup(`; and
 * inside recomputeRollup (the mutation call site of deriveInspectionRollup —
 * §4.5, C-17): `tx.roadsideViolation.aggregate(` < `deriveInspectionRollup(`
 * < `tx.roadsideInspection.update(`. The module contains EXACTLY ONE
 * `FOR UPDATE` (inside lockInspection) and EXACTLY ONE
 * `deriveInspectionRollup(` call. transitionInspection carries no literal
 * `status ===`/`!==` comparison — nextStatus() is the only legality check.
 *
 * Why: a refactor that recomputes before inserting ("cheaper") produces a
 * rollup that omits the row being added; a second FOR UPDATE on violations
 * before the inspection is an ABBA with a concurrent add.
 *
 * Comment-stripped (C-62, the shared tokenizer-lite strip): this file's own
 * prose names every marker. Falsified by moving addViolation's lock below
 * the create → red HERE. Note the division of labour (panel L2-F2): a lock
 * merely below the create but still above the findMany is caught ONLY by
 * this index-order scan; deleting the lock, or moving it below the
 * aggregate, is what makes roadside-rollup.concurrency.db.test.ts case 2
 * read 20000 (receipt B9′ did both).
 */
const WRITE_TS = join(process.cwd(), "src/lib/roadside/write.ts");

const stripComments = stripTsComments;

function functionBody(code: string, name: string): string {
  const marker = new RegExp(`(?:export )?async function ${name}\\(`);
  const start = code.search(marker);
  expect(start, `${name} not found in write.ts`).toBeGreaterThan(-1);
  const braceStart = code.indexOf("{", start);
  let depth = 0;
  let i = braceStart;
  for (; i < code.length; i += 1) {
    if (code[i] === "{") depth += 1;
    if (code[i] === "}") {
      depth -= 1;
      if (depth === 0) break;
    }
  }
  return code.slice(braceStart, i + 1);
}

const VIOLATION_WRITERS = ["addViolation", "updateViolation", "removeViolation"] as const;

describe("roadside write — lock order (C-57)", () => {
  const stripped = stripComments(readFileSync(WRITE_TS, "utf8"));

  for (const name of VIOLATION_WRITERS) {
    it(`${name}: lockInspection( < tx.roadsideViolation. < recomputeRollup(`, () => {
      const body = functionBody(stripped, name);
      const lock = body.search(/lock(Mutable)?Inspection\(/);
      const violationWrite = body.search(/tx\.roadsideViolation\./);
      const recompute = body.search(/recomputeRollup\(/);
      expect(lock, "lock call not found").toBeGreaterThan(-1);
      expect(violationWrite, "violation delegate not found").toBeGreaterThan(-1);
      expect(recompute, "recomputeRollup not found").toBeGreaterThan(-1);
      expect(lock).toBeLessThan(violationWrite);
      expect(violationWrite).toBeLessThan(recompute);
      expect((body.match(/recomputeRollup\(/g) ?? []).length).toBe(1);
    });
  }

  it("lockMutableInspection delegates to lockInspection (the shared steps 1+2 are the SAME lock)", () => {
    const body = functionBody(stripped, "lockMutableInspection");
    expect(body.search(/lockInspection\(/)).toBeGreaterThan(-1);
  });

  it("recomputeRollup: database aggregates, then deriveInspectionRollup, then the inspection update", () => {
    const body = functionBody(stripped, "recomputeRollup");
    const aggregate = body.search(/tx\.roadsideViolation\.aggregate\(/);
    const count = body.search(/tx\.roadsideViolation\.count\(/);
    const derive = body.search(/deriveInspectionRollup\(/);
    const update = body.search(/tx\.roadsideInspection\.update\(/);
    expect(aggregate).toBeGreaterThan(-1);
    expect(count).toBeGreaterThan(-1);
    expect(derive).toBeGreaterThan(-1);
    expect(update).toBeGreaterThan(-1);
    expect(aggregate).toBeLessThan(derive);
    expect(count).toBeLessThan(derive);
    expect(derive).toBeLessThan(update);
  });

  it("the module has EXACTLY ONE FOR UPDATE (inside lockInspection)", () => {
    // Template-literal bodies were blanked by stripComments above, so count in
    // the RAW source with the comment lines removed by a line-based strip.
    const raw = readFileSync(WRITE_TS, "utf8")
      .split("\n")
      .filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line))
      .join("\n");
    expect((raw.match(/FOR UPDATE/g) ?? []).length).toBe(1);
    const lockBody = functionBody(stripComments(raw), "lockInspection");
    expect(lockBody.length).toBeGreaterThan(0);
  });

  it("deriveInspectionRollup has EXACTLY TWO call sites — the createInspection seed ([]) and recomputeRollup — never a third (§4.5 / §5.1 step 3)", () => {
    expect((stripped.match(/deriveInspectionRollup\(/g) ?? []).length).toBe(2);
    expect(functionBody(stripped, "createInspection")).toMatch(/deriveInspectionRollup\(\[\]\)/);
    expect(functionBody(stripped, "recomputeRollup")).toMatch(/deriveInspectionRollup\(rows\)/);
  });

  it("transitionInspection never compares status to a literal — nextStatus() is the only legality check (§4.5)", () => {
    const body = functionBody(stripped, "transitionInspection");
    expect(body).not.toMatch(/status\s*[!=]==\s*["'`]/);
    expect(body).not.toMatch(/["'`]\s*[!=]==\s*(row\.)?status/);
    expect(body.search(/nextStatus\(/)).toBeGreaterThan(-1);
  });
});
