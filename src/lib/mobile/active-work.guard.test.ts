import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * ONE definition of "which Trip statuses own a driver's freight", and one
 * definition of "is this load still the driver's active work".
 *
 * Four hand-maintained trip-status lists shipped at once and no two agreed
 * (D-2026-0908-33): the loads route and the native workflow write refusal said
 * Released/InProgress/AllDelivered/Completed, the /work snapshot said
 * Ready/Released/InProgress/AllDelivered, PTI's trip branch said every
 * non-terminal status and PTI's direct branch said "any membership at all".
 * The driver read the difference as two Route-queue rows he could not open.
 *
 * This guard reads the SOURCE with comments stripped, so the sentence
 * explaining the rule can never be what satisfies it.
 */
const ROOT = path.resolve(
  path.dirname(new URL(import.meta.url).pathname),
  "..",
  "..",
  ".."
);

/**
 * Every site that answers a trip-status question, WITH the question it answers.
 *
 * Two questions, one module. OWNERSHIP ("who executes this freight?") includes
 * `Completed`, because the workflow writer refuses direct commands on a closed
 * trip's loads with `trip_owned`. WORKSPACE ("which trip is this driver working
 * right now?") excludes it, because a closed trip is a record, not a workspace.
 *
 * The three `workspace, intentionally` entries were reviewed and deliberately
 * left on the narrower set (D-2026-0908-33 review): each one only SCOPES or
 * ROUTES a read — which trip does this inspection/COD prompt belong to — and
 * none of them is the authorization gate. They are listed here so the next
 * reader finds the decision instead of re-litigating it, and so they cannot
 * quietly grow a private literal.
 */
const SITES = [
  { path: "src/app/api/mobile/v1/loads/route.ts", role: "ownership" },
  { path: "src/lib/mobile/workflow-server.ts", role: "ownership (write refusal)" },
  { path: "src/lib/mobile/trip-work-contract.ts", role: "workspace alias" },
  { path: "src/lib/mobile/trip-work-server.ts", role: "ownership + workspace" },
  { path: "src/lib/pti-equipment.ts", role: "PTI equipment" },
  {
    path: "src/app/api/mobile/v1/inspections/route.ts",
    role: "workspace, intentionally",
  },
  {
    path: "src/lib/inspection-execution-authority.ts",
    role: "workspace, intentionally",
  },
  { path: "src/lib/mobile/cod-read.ts", role: "workspace, intentionally" },
] as const;

function sourceWithoutComments(relative: string): string {
  return readFileSync(path.join(ROOT, relative), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/(^|[^:])\/\/[^\n]*/gm, "$1");
}

/**
 * Trip-only lifecycle names. `Completed` and `Cancelled` are deliberately
 * absent: they collide with DriverWorkflowState and Load.status, and a guard
 * that matched them would fire on every legitimate
 * `status: { notIn: ["Delivered", "Cancelled"] }`.
 */
const TRIP_ONLY_STATUS = /"(?:Planning|Ready|Released|InProgress|AllDelivered)"/g;
const ARRAY_LITERAL = /\[[^[\]]*\]/g;
const IMPORTS_ACTIVE_WORK =
  /from\s+"(?:@\/lib\/mobile\/active-work|\.\/active-work|\.\.\/mobile\/active-work)"/;

describe("one trip-ownership predicate for driver work", () => {
  it.each(SITES)("$path ($role) imports the shared active-work module", ({ path: relative }) => {
    expect(sourceWithoutComments(relative)).toMatch(IMPORTS_ACTIVE_WORK);
  });

  it("keeps PTI out of the work business entirely", () => {
    // OWNER RULING 2026-09-08: a pre-trip is a DOT inspection of the driver's
    // own rig, not a step in a load's workflow. If this file reads Loads again,
    // PTI has re-acquired an opinion about dispatched work and can once more
    // contradict the Today screen.
    const pti = sourceWithoutComments("src/lib/pti-equipment.ts");
    expect(pti).not.toMatch(/tx\.load\b/);
    expect(pti).not.toMatch(/no_active_job/);
  });

  it.each(SITES)("$path ($role) spells no trip-status array literal of its own", ({ path: relative }) => {
    const offenders = (
      sourceWithoutComments(relative).match(ARRAY_LITERAL) ?? []
    ).filter(
      (literal) => (literal.match(TRIP_ONLY_STATUS) ?? []).length >= 2
    );
    expect(offenders).toEqual([]);
  });
});
