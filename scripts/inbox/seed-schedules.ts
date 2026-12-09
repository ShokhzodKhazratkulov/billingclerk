/**
 * Seed `GraphSchedule` rows from the in-repo registry (INBOX R5).
 *
 * Run it:
 *   npm run seed:inbox-schedules                 # DRY RUN (default)
 *   npm run seed:inbox-schedules -- --write      # commit
 *   npm run seed:inbox-schedules -- --org=<id>   # one tenant
 *
 * DEPLOY ORDER. `/api/cron/tick` only ever runs what a `GraphSchedule` row asks
 * for, so until this script has been run with `--write` the tick is a no-op
 * that costs one query per tenant. That is the intended posture: the route can
 * ship, be observed, and be reverted before any engine is driven by it. The
 * production `--write` therefore belongs in the DEPLOY BATCH, after the route
 * is live and has been seen answering.
 *
 * IDEMPOTENT, AND IT NEVER EDITS AN EXISTING ROW. `ensureSchedulesForOrg`
 * inserts what is missing and leaves everything else exactly as it is — see its
 * own header for why re-enabling a graph an operator paused would be the worst
 * possible side effect of "just re-running the seeder".
 *
 * ALL THE RULES LIVE IN `src/lib/inbox/schedules.ts`; this file parses flags,
 * enumerates organizations, prints, and sets the exit code, so the behaviour is
 * covered by vitest (which includes `src/**` and `tests/**` only).
 *
 * The `--tsconfig` is not optional (the `seed-payer-aliases.ts` precedent): the
 * imported chain is marked `import "server-only"`, a Next build-time marker
 * with no npm package behind it, and `scripts/tsconfig.na.json` aliases it to a
 * shim exactly as `vitest.config.mts` does.
 *
 * `.ts`, NOT `.mts`, AND THAT WAS MEASURED. Under tsx an `.mts` entry point is
 * forced ESM, and `import prisma from "../../src/lib/db"` then binds the MODULE
 * NAMESPACE instead of the default export: `prisma.organization` and
 * `prisma.$disconnect` are both `undefined`, which surfaces only at runtime and
 * only on the code path that touches them (the `--org=` branch skips the
 * enumeration entirely, so a smoke test can pass while the full run breaks).
 * `.ts` gets the CJS interop and matches `scripts/seed-payer-aliases.ts`, the
 * one script of this shape that is known to run.
 *
 * EXIT CODE. `0` only when EVERY org completed; one tenant's failure is logged,
 * counted, and the run continues, then the process exits non-zero so a wrapper
 * cannot mistake a partial run for a clean one.
 */
import "dotenv/config";

import prisma from "../../src/lib/db";
import { withOrg } from "../../src/lib/with-org";
import {
  INBOX_SCHEDULE_REGISTRY,
  ensureSchedulesForOrg,
} from "../../src/lib/inbox/schedules";

/** Printed on EVERY run, dry or write. The lease protects tick-vs-tick; it does
 *  NOT protect tick-vs-an old external trigger for the two sweep routes. */
const DEPLOY_ORDER_WARNING = [
  "",
  "  ⚠ DEPLOY ORDER — READ BEFORE --write IN PRODUCTION",
  "    Seeding these rows starts a SECOND driver for graphs the external",
  "    cron-job.org triggers may still be driving. The GraphSchedule lease",
  "    coordinates tick-vs-tick ONLY: /api/cron/recon-agent and /api/cron/verify-agent",
  "    take no lease at all, so an external trigger",
  "    can run the same engine concurrently with a tick that holds the lease.",
  "    RETIRE THOSE EXTERNAL TRIGGERS IN THE SAME DEPLOY BATCH AS THIS SEED —",
  "    not before (the graphs would go dark), not after (a dual-driver window).",
  "",
].join("\n");

interface Flags {
  write: boolean;
  orgId: string | null;
}

function parseFlags(argv: readonly string[]): Flags {
  const orgArg = argv.find((a) => a.startsWith("--org="));
  return {
    write: argv.includes("--write"),
    orgId: orgArg ? orgArg.slice("--org=".length).trim() || null : null,
  };
}

async function main(): Promise<number> {
  const flags = parseFlags(process.argv.slice(2));
  const now = new Date();

  console.log(`inbox schedules — ${flags.write ? "WRITE" : "DRY RUN (pass --write to commit)"}`);
  console.log(DEPLOY_ORDER_WARNING);
  for (const spec of INBOX_SCHEDULE_REGISTRY) {
    console.log(
      `  registry: ${spec.graphKey} every ${spec.cadenceMinutes}m ` +
        `(enabled=${spec.enabled}) — ${spec.rationale}`
    );
  }

  const orgs = flags.orgId
    ? [{ id: flags.orgId }]
    : await prisma.organization.findMany({ select: { id: true }, orderBy: { id: "asc" } });

  let failures = 0;
  for (const { id: orgId } of orgs) {
    try {
      if (!flags.write) {
        // DRY RUN reads exactly what the write path would key on, so the
        // preview cannot disagree with the commit.
        const existing = await withOrg(orgId, (tx) =>
          tx.graphSchedule.findMany({
            where: { orgId },
            select: { graphKey: true, cadenceMinutes: true, enabled: true, nextRunAt: true },
            orderBy: { graphKey: "asc" },
          })
        );
        const have = new Set(existing.map((r) => r.graphKey));
        const missing = INBOX_SCHEDULE_REGISTRY.filter((s) => !have.has(s.graphKey));
        console.log(
          `  ${orgId}: would create [${missing.map((s) => s.graphKey).join(", ") || "-"}], ` +
            `leave [${existing.map((r) => r.graphKey).join(", ") || "-"}] untouched`
        );
        continue;
      }
      const result = await withOrg(orgId, (tx) =>
        ensureSchedulesForOrg(tx, orgId, now)
      );
      console.log(
        `  ${orgId}: created [${result.created.join(", ") || "-"}], ` +
          `existing [${result.existing.join(", ") || "-"}]`
      );
    } catch (e) {
      failures += 1;
      console.error(`  ${orgId}: FAILED — ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  console.log(`done — ${orgs.length} org(s), ${failures} failure(s)`);
  // Printed LAST as well as first: the operator who scrolled past the header
  // while the org list streamed by still ends on the ordering requirement.
  if (flags.write) console.log(DEPLOY_ORDER_WARNING);
  return failures === 0 ? 0 : 1;
}

main()
  .then(async (code) => {
    await prisma.$disconnect();
    process.exit(code);
  })
  .catch(async (e) => {
    console.error(e);
    await prisma.$disconnect();
    process.exit(1);
  });
