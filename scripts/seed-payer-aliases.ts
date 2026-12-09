/**
 * Recall fix F3 — seed the CustomerPayerAlias table from the code-side PAYER_FAMILIES
 * constant, once per org. THE CLI ONLY.
 *
 * Run it:
 *   npm run seed:payer-aliases                 # dry run
 *   npm run seed:payer-aliases -- --write      # commit
 *   npm run seed:payer-aliases -- --org=<id>   # one tenant
 *
 * DEPLOY ORDER MATTERS — this step is NOT optional after the migration. The table SUPERSEDES
 * the deleted code-side PAYER_FAMILIES expansion, so an unseeded table means no aliases at all
 * for any org. Sequence and rationale: docs/PAYER_ALIAS_DEPLOY.md and the migration header of
 * 20260808222649_customer_payer_alias.
 *
 * The `--tsconfig` is not optional (same reason as na-backfill-verify.ts): this script imports
 * the SAME resolution the runtime uses, and that chain is marked `import "server-only"`, a Next
 * build-time marker with no npm package behind it. `scripts/tsconfig.na.json` aliases it to
 * `scripts/server-only-shim.ts`, exactly as `vitest.config.mts` does for the test run.
 *
 * ALL OF THE LOGIC LIVES IN `src/lib/recon-agent/seed-payer-aliases.ts` — this file parses
 * flags, enumerates organizations, prints, and sets the exit code, nothing else, so the rules
 * are covered by vitest (which includes `src/**` and `tests/**` only).
 *
 * DRY RUN BY DEFAULT. It is idempotent: re-running after a successful pass reports every row as
 * "exists" and writes nothing new. Families that resolve to zero or 2+ customers are SKIPPED
 * WITH A REASON printed by name — never guessed.
 *
 * Flags:
 *   --write      actually write (DEFAULT IS DRY RUN)
 *   --org=<id>   one tenant (default: every organization)
 *
 * EXIT CODE. `0` only when EVERY org completed; one tenant's failure is logged, counted, and
 * the run continues, then the process exits non-zero so a wrapper cannot mistake a partial run
 * for a clean one.
 */
import "dotenv/config";

import prisma from "../src/lib/db";
import {
  formatSkips,
  seedPayerAliasesForOrg,
} from "../src/lib/recon-agent/seed-payer-aliases";

interface Flags {
  write: boolean;
  orgId: string | null;
}

function parseFlags(argv: readonly string[]): Flags {
  const flags: Flags = { write: false, orgId: null };
  for (const arg of argv) {
    if (arg === "--write") flags.write = true;
    else if (arg.startsWith("--org=")) flags.orgId = arg.slice("--org=".length);
    else throw new Error(`unrecognized flag ${JSON.stringify(arg)}`);
  }
  return flags;
}

async function runOneOrg(orgId: string, flags: Flags): Promise<void> {
  const result = await seedPayerAliasesForOrg(orgId, { write: flags.write });
  console.log(
    `[${orgId}] customers=${result.customers} planned=${result.rows.length} ` +
      (flags.write
        ? `created=${result.created} exists=${result.existing} conflicts=${result.conflicts}`
        : "(dry run — nothing written)") +
      ` skippedFamilies=${result.skipped.length}`
  );
  // Every row by name: an operator must be able to read exactly which payer string was taught
  // to reach which customer, not just a count. A conflict row names the INCUMBENT — the
  // human-taught mapping that won — because that disagreement is exactly what an operator
  // needs to see to judge whether the tenant's teaching or the constant is right.
  for (const row of result.rows) {
    console.log(
      `[${orgId}]   ${row.result.padEnd(8)} ${row.normalizedKey} → ${row.customerName} (${row.customerId})` +
        (row.result === "conflict" ? ` — key already maps to ${row.existingCustomerId}; not changed` : "")
    );
  }
  for (const line of formatSkips(result)) console.log(line);
}

async function main(): Promise<void> {
  const flags = parseFlags(process.argv.slice(2));
  const orgs =
    flags.orgId !== null
      ? [{ id: flags.orgId }]
      : await prisma.organization.findMany({ select: { id: true }, orderBy: { id: "asc" } });

  console.log(`[seed-payer-aliases] write=${flags.write} orgs=${orgs.length}`);

  let failed = 0;
  for (const { id: orgId } of orgs) {
    // PER-ORG ISOLATION: one tenant's failure must not abort the fan-out and silently leave
    // every LATER org unseeded.
    try {
      await runOneOrg(orgId, flags);
    } catch (e) {
      failed += 1;
      console.error(`[${orgId}] FAILED: ${e instanceof Error ? e.message : String(e)}`);
      if (e instanceof Error && e.stack !== undefined) console.error(e.stack);
    }
  }

  console.log(`[seed-payer-aliases] done orgs=${orgs.length} failed=${failed}`);
  if (failed > 0) process.exitCode = 1;
}

main()
  .catch((error: unknown) => {
    console.error("[seed-payer-aliases] failed", error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
