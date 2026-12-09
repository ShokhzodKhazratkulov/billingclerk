import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { takeAdvisoryXactLock } from "./advisory-lock";

describe("takeAdvisoryXactLock", () => {
  it("takes the lock through $executeRaw (never $queryRaw — void deserialization)", async () => {
    const calls: { sql: string; values: unknown[] }[] = [];
    const tx = {
      $executeRaw: (strings: TemplateStringsArray, ...values: unknown[]) => {
        calls.push({ sql: strings.join("?"), values });
        return Promise.resolve(1);
      },
    };
    await takeAdvisoryXactLock(tx as never, "org_x:expense:req-1");
    expect(calls).toHaveLength(1);
    expect(calls[0].sql).toContain("pg_advisory_xact_lock(hashtextextended(");
    expect(calls[0].values).toEqual(["org_x:expense:req-1"]);
  });
});

// pg_advisory_xact_lock returns SQL `void`; the Prisma driver-adapter stack
// (queryCompiler + @prisma/adapter-pg 7.8.0) throws "Failed to deserialize
// column of type 'void'" on any $queryRaw that selects it. This 500'd every
// idempotent mobile write in production from 2026-07-29 (deploy of #295)
// until the takeAdvisoryXactLock helper landed — and no mocked unit test
// could see it (D-2026-0805-1 / DEFECT_LOG C-20).
describe("advisory-lock regression pins", () => {
  const repoRoot = join(__dirname, "..", "..");

  it("no source file selects an advisory lock via $queryRaw/$queryRawUnsafe", () => {
    const offenders: string[] = [];
    // Catches: plain/multiline templates, nested generics
    // ($queryRaw<Array<{id:string}>>), $queryRawUnsafe, and call-form usage.
    const pattern = /\$queryRaw(?:Unsafe)?(?:<[\s\S]*?>)?\s*[`(][\s\S]{0,300}?pg_advisory/;
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) {
          if (entry.name === "node_modules" || entry.name === ".next") continue;
          walk(full);
        } else if (
          /\.(ts|tsx|mjs)$/.test(entry.name) &&
          !entry.name.endsWith(".test.ts") &&
          // The helper's own doc comment names the forbidden form.
          entry.name !== "advisory-lock.ts"
        ) {
          if (pattern.test(readFileSync(full, "utf8"))) offenders.push(full);
        }
      }
    };
    for (const dir of ["src", "e2e", "scripts"]) walk(join(repoRoot, dir));
    expect(offenders).toEqual([]);
  });

  // The scan above forbids the broken FORM; this pins lock PRESENCE — deleting
  // a lock call entirely must also fail the suite (most sites' mocked units
  // cannot tell, F3 of the 2026-08-05 adversarial review).
  it("every idempotent write site still takes its advisory lock", () => {
    const helperSites = [
      // The two evidence-attach helpers moved out of inspection.ts at the
      // 600-LOC ratchet and took their advisory locks with them. Pinned by
      // their new home, because a pin naming only the old file goes quiet the
      // moment code moves — which is exactly when a lock is easiest to drop.
      // inspection.ts's own remaining write sites are guarded differently; see
      // the row-lock assertion below.
      "src/lib/inspection-evidence-write.ts",
      "src/lib/mobile/cod-server.ts",
      "src/lib/mobile/expense-server.ts",
      "src/lib/mobile/finance-mutations.ts",
      "src/lib/mobile/workflow-server.ts",
      "src/lib/mobile/stop-feedback.ts",
      "src/lib/mobile/operations-state.ts",
      "src/lib/mobile/operations-messaging.ts",
      "src/lib/mobile/operations-location.ts",
      "src/lib/mobile/mobile-device.ts",
    ];
    for (const file of helperSites) {
      expect(
        readFileSync(join(repoRoot, file), "utf8").includes("await takeAdvisoryXactLock("),
        `${file} lost its takeAdvisoryXactLock call`
      ).toBe(true);
    }
    const tripWriteLocks = [
      ["src/lib/trips/ownership.ts", "await takeAdvisoryXactLock("],
      ["src/lib/trips/command-store.ts", "await takeAdvisoryXactLock("],
      ["src/lib/trips/create.ts", "await takeAdvisoryXactLock("],
      ["src/lib/trips/membership.ts", "await takeLoadOwnerLock("],
      ["src/lib/trips/assignment.ts", "await beginTripCommand("],
      ["src/lib/trips/reorder.ts", "await beginTripCommand("],
      ["src/lib/trips/cancel.ts", "await beginTripCommand("],
      ["src/lib/loads/create.ts", "await takeLoadOwnerLock("],
      ["src/lib/loads/assign-driver.ts", "await takeLoadOwnerLock("],
      ["src/app/api/loads/route.ts", "await takeLoadOwnerLock("],
    ] as const;
    for (const [file, lockCall] of tripWriteLocks) {
      expect(
        readFileSync(join(repoRoot, file), "utf8").includes(lockCall),
        `${file} lost its Trip Operations ownership/command lock`
      ).toBe(true);
    }
    // pnl-sync deliberately keeps its original hashtext keyspace, inline.
    expect(
      readFileSync(join(repoRoot, "src/lib/qbo/pnl-sync.ts"), "utf8")
    ).toMatch(/\$executeRaw`SELECT pg_advisory_xact_lock\(hashtext\(/);
    // The inspection phase machine serializes on the ORDER row itself rather
    // than an advisory key. The statement now lives in inspection-core.ts,
    // because sign is no longer its only taker: every condition-mark WRITE takes
    // it too, and that is what makes the coherence rule on
    // pickup/deliveryConditionNoDamageAt true — signPickup reads the damage
    // count and writes the clean claim in two statements, so an insert
    // committing between them would leave both a mark and a clean claim on the
    // same row under READ COMMITTED.
    expect(
      readFileSync(join(repoRoot, "src/lib/inspection-core.ts"), "utf8")
    ).toMatch(/FOR UPDATE OF o/);
    // Every site that must TAKE it. A pin on the SQL alone would stay green
    // while a caller quietly stopped calling — which is the whole failure mode
    // this file exists for.
    const orderLockSites = [
      "src/lib/inspection.ts",
      "src/lib/inspection-evidence-write.ts",
      "src/app/api/inspect/damage/route.ts",
    ];
    for (const file of orderLockSites) {
      expect(
        readFileSync(join(repoRoot, file), "utf8").includes("lockInspectionOrder("),
        `${file} lost its lockInspectionOrder call`
      ).toBe(true);
    }
  });
});
