import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * CLASS GUARD for the Trip-feature lock order (DEFECT_LOG C-57).
 *
 * `trip-feature:<orgId>` is org-wide and the coarsest lock any Trip-touching
 * writer takes, and `withOrg` is a real interactive transaction, so every lock
 * is held to COMMIT. One writer taking it AFTER a Driver/Order/Load row lock
 * while another takes it BEFORE is an ABBA cycle that PostgreSQL resolves by
 * killing a transaction — a 500 on either the driver's phone or the
 * dispatcher's board. That is exactly how the COD path shipped.
 *
 * The rule this pins: in any single module that takes both, the feature gate
 * comes FIRST. The scan reads CODE, not prose — comments are stripped before
 * the index math, so a file cannot pass by explaining itself.
 */
const REPO_ROOT = join(__dirname, "..", "..", "..");
const SETTINGS_FILE = "src/lib/trips/settings.ts";
const ROW_LOCK =
  /FOR UPDATE|\b(?:lockOrderThenLoadTx|lockOrdersThenLoadsTx|lockLoadDriverRowsTx|lockDriversThenOrderLoadTx)\s*\(/;

/**
 * Derivation rule: a "gate" is `takeTripFeatureLock` itself plus EVERY exported
 * function in `settings.ts` whose body calls it. Hardcoding the two obvious
 * names would have left `requireFleetAssetWritesEnabledTx` and
 * `updateTripSettingsTx` — which take the identical `trip-feature:<orgId>` key
 * — invisible to the scan, so a future caller could reopen C-57 through them
 * while this suite stayed green. The census test below fails when the derived
 * set changes, so a NEW gate cannot slip in unreviewed either.
 */
function tripFeatureGateNames(): string[] {
  const settings = stripComments(readFileSync(join(REPO_ROOT, SETTINGS_FILE), "utf8"));
  const names = new Set(["takeTripFeatureLock"]);
  const declarations = [...settings.matchAll(/export async function (\w+)\s*\(/g)];
  declarations.forEach((match, index) => {
    const start = match.index ?? 0;
    const end = declarations[index + 1]?.index ?? settings.length;
    if (settings.slice(start, end).includes("takeTripFeatureLock(")) names.add(match[1]);
  });
  return [...names].sort();
}

function gatePattern(): RegExp {
  return new RegExp(`\\b(?:${tripFeatureGateNames().join("|")})\\s*\\(`);
}

/**
 * Blanks comments while preserving offsets and leaving string/template bodies
 * intact — the row locks live inside SQL template literals, so those must
 * survive, and `//` inside them must not be mistaken for a comment.
 */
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

function sourceFiles(): string[] {
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === "node_modules" || entry.name === ".next") continue;
        walk(full);
        continue;
      }
      if (!/\.tsx?$/.test(entry.name)) continue;
      if (/\.test\.tsx?$/.test(entry.name)) continue;
      files.push(full);
    }
  };
  walk(join(REPO_ROOT, "src"));
  return files;
}

describe("Trip feature lock order", () => {
  const GATE = gatePattern();

  it("derives the gate list from settings.ts, so every taker of the key counts", () => {
    // `settings.ts` owns the `trip-feature:<orgId>` key. A new exported helper
    // that takes it must be reviewed against this order, not silently exempted.
    expect(tripFeatureGateNames()).toEqual([
      "requireFleetAssetWritesEnabledTx",
      "requireTripWritesEnabledTx",
      "takeTripFeatureLock",
      "updateTripSettingsTx",
    ]);
    expect(GATE.test("await requireFleetAssetWritesEnabledTx(tx, orgId)")).toBe(true);
    expect(GATE.test("await updateTripSettingsTx(tx, orgId, patch)")).toBe(true);
  });

  it("every module taking both takes the Trip feature lock before any row lock", () => {
    const offenders: string[] = [];
    for (const file of sourceFiles()) {
      const code = stripComments(readFileSync(file, "utf8"));
      const gate = code.search(GATE);
      const row = code.search(ROW_LOCK);
      if (gate === -1 || row === -1) continue;
      if (gate > row) {
        const line = code.slice(0, row).split("\n").length;
        offenders.push(`${relative(REPO_ROOT, file)} locks a row at line ${line} before its Trip feature gate`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it("keeps the census of modules that take both non-empty", () => {
    // A stripComments bug, a renamed helper, or a moved call would silently
    // empty the scan above and it would pass while proving nothing.
    const both = sourceFiles().filter((file) => {
      const code = stripComments(readFileSync(file, "utf8"));
      return GATE.test(code) && ROW_LOCK.test(code);
    });
    expect(both.map((file) => relative(REPO_ROOT, file)).sort()).toEqual([
      "src/app/api/mobile/v1/inspections/route.ts",
      "src/app/api/settlements/read-create.ts",
      "src/lib/inspection-execution-authority.ts",
      "src/lib/mobile/cod-server.ts",
    ]);
  });

  it("gates the dispatcher Trip membership route before its lib takes Order/Load rows", () => {
    // The cross-file half of the same cycle: the route holds the gate, the lib
    // it calls takes the rows. Reversing these two statements re-opens it.
    const route = stripComments(
      readFileSync(join(REPO_ROOT, "src/app/api/trips/[id]/loads/route.ts"), "utf8")
    );
    const gate = route.search(GATE);
    expect(gate).toBeGreaterThan(-1);
    expect(gate).toBeLessThan(route.search(/\b(?:addLoadToTrip|removeLoadFromTrip)\s*\(tx/));

    const membership = stripComments(
      readFileSync(join(REPO_ROOT, "src/lib/trips/membership.ts"), "utf8")
    );
    expect(membership).toMatch(ROW_LOCK);
    // Membership must not take the gate itself: a second acquisition inside the
    // row-lock section would reintroduce the inverted order the route prevents.
    expect(membership).not.toMatch(GATE);
  });
});
