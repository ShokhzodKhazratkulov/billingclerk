import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * CLASS GUARD for the compliance write's lock order (C-57,
 * docs/DEFECT_LOG.md:3709). Modeled on src/lib/trips/lock-order.test.ts.
 *
 * The rule: inside EACH of write.ts's two lock-taking writers'
 * (upsertSlotAndVersion AND addVersionToSlot — R2-5/test-honesty F2) body,
 * the slot's `FOR UPDATE` must come before the outgoing version's
 * `complianceDocVersion.updateMany(... supersededAt ...)`, which must come
 * before the incoming version's `complianceDocVersion.create(...)`. `withOrg`
 * is a real interactive transaction holding every lock to COMMIT, so a writer
 * that reorders these takes the locks in a different sequence than the one
 * other concurrent caller of this SAME function takes them in — and two
 * orderings on one tenant is an ABBA cycle Postgres resolves by killing a
 * transaction. Looping over BOTH writer names (rather than only
 * upsertSlotAndVersion, the original gap) also means a future rename of
 * either function cannot silently drop it from coverage: `functionBody`'s own
 * assertion fails loudly if the marker disappears.
 *
 * Comment-stripped scan (C-62): a guard that matches its own explaining
 * comment protects nothing — this file's OWN prose says "FOR UPDATE" and
 * "complianceDocVersion.create" in English, so blanking comments first is
 * mandatory or this test would pass by reading itself.
 */
const WRITE_TS = join(process.cwd(), "src/lib/compliance/write.ts");

/** Blanks comments while preserving offsets and leaving string/template
 *  literal bodies intact — the SQL keywords live inside tagged template
 *  literals, so those must survive. Copied from trips/lock-order.test.ts. */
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

function functionBody(code: string, name: string): string {
  const marker = `export async function ${name}(`;
  const start = code.indexOf(marker);
  expect(start, `${name} not found in write.ts`).toBeGreaterThan(-1);
  // Brace-counting from the function's first `{` finds the exact body end —
  // robust against any other `export async function` appearing later.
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

const LOCK_TAKING_WRITERS = ["upsertSlotAndVersion", "addVersionToSlot"] as const;

describe("compliance write — lock order (C-57)", () => {
  const stripped = stripComments(readFileSync(WRITE_TS, "utf8"));

  for (const name of LOCK_TAKING_WRITERS) {
    describe(name, () => {
      const body = functionBody(stripped, name);

      it("locks the slot (FOR UPDATE) before superseding the outgoing version", () => {
        const forUpdate = body.search(/FOR UPDATE/);
        const supersede = body.search(/complianceDocVersion\.updateMany\(/);
        expect(forUpdate, "FOR UPDATE not found").toBeGreaterThan(-1);
        expect(supersede, "complianceDocVersion.updateMany not found").toBeGreaterThan(-1);
        expect(forUpdate).toBeLessThan(supersede);
      });

      it("supersedes the outgoing version before inserting the incoming one", () => {
        const supersede = body.search(/complianceDocVersion\.updateMany\(/);
        const create = body.search(/complianceDocVersion\.create\(/);
        expect(create, "complianceDocVersion.create not found").toBeGreaterThan(-1);
        expect(supersede).toBeLessThan(create);
      });

      it("all three markers are present exactly once in the body (a duplicate would make the order ambiguous)", () => {
        const forUpdateCount = (body.match(/FOR UPDATE/g) ?? []).length;
        const supersedeCount = (body.match(/complianceDocVersion\.updateMany\(/g) ?? []).length;
        const createCount = (body.match(/complianceDocVersion\.create\(/g) ?? []).length;
        expect({ forUpdateCount, supersedeCount, createCount }).toEqual({
          forUpdateCount: 1,
          supersedeCount: 1,
          createCount: 1,
        });
      });
    });
  }
});
