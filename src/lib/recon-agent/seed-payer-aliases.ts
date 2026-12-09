/**
 * Recall fix F3 — the idempotent SEED that turns the code-side PAYER_FAMILIES constant into
 * CustomerPayerAlias rows, once per org.
 *
 * The logic lives HERE, not in scripts/, for the reason na-backfill-verify.ts states plainly:
 * `vitest.config.ts` includes `src/**` and `tests/**` only, so anything written in scripts/ is
 * untestable — which is how three defects survived review there. scripts/seed-payer-aliases.ts
 * parses flags, prints, and sets the exit code; nothing else.
 *
 * RESOLUTION IS DONE AT SEED TIME, and it is allowed to refuse. planPayerFamilySeed resolves
 * each family's member NAMES against this org's customers: zero matching customers (nothing to
 * alias to) or two or more (which member is the payer?) is SKIPPED WITH A LOGGED REASON, never
 * guessed. That refusal is the same rule the runtime enforces, so the seed can only ever write
 * mappings the old code-side expansion would itself have produced.
 *
 * IDEMPOTENT twice over: a member that already resolves by a customer's own name is not
 * written at all, and every write goes through learnPayerAlias, whose unique index turns a
 * repeat into "exists" instead of a duplicate or a throw. Re-running is a no-op.
 *
 * DRY RUN BY DEFAULT (house script safety model): `write: false` computes and reports the exact
 * plan without touching the database.
 */
import "server-only";
import type { Prisma } from "@prisma/client";
import { withOrg } from "@/lib/with-org";
import {
  customerNameKeyMap,
  planPayerFamilySeed,
  type PayerFamilySkip,
} from "@/lib/recon-agent/payer-alias-resolve";
import {
  learnPayerAlias,
  lockPayerCustomerNamespace,
  PAYER_ALIAS_SOURCE,
} from "@/lib/recon-agent/payer-alias-store";

/** What one planned alias row did (or would do). */
export interface SeedRowOutcome {
  normalizedKey: string;
  customerId: string;
  customerName: string;
  /** "created" = written now; "exists" = this org already maps that payer key to the SAME
   *  customer (unique index); "conflict" = the key is already taken by a DIFFERENT customer
   *  (a human-taught alias wins — the seed never overwrites, and reports who holds it);
   *  "planned" = dry run, nothing written. */
  result: "created" | "exists" | "planned" | "conflict";
  /** conflict only: the customer that actually holds the key. */
  existingCustomerId?: string;
}

/** One org's seed outcome — every row and every refusal, reported by name. */
export interface SeedPayerAliasResult {
  orgId: string;
  write: boolean;
  /** Customers the org holds (the denominator the resolution ran against). */
  customers: number;
  rows: SeedRowOutcome[];
  created: number;
  existing: number;
  /** Keys a human already mapped to a DIFFERENT customer. Nothing was overwritten; each
   *  conflicted row names the incumbent so an operator can judge the disagreement. */
  conflicts: number;
  skipped: PayerFamilySkip[];
}

/** Seed one org on a caller-owned tenant transaction (exported for real-Postgres testing). */
export async function seedPayerAliasesInTx(
  tx: Prisma.TransactionClient,
  orgId: string,
  options: { write: boolean }
): Promise<SeedPayerAliasResult> {
  // A production deployment can overlap the old build's Customer creates/renames/deletes.
  // For a write, take the SAME namespace lock as the click path BEFORE the definitive
  // customer snapshot and plan. If a writer is already in flight we wait, then re-read its
  // committed name; if the seed wins, that writer waits until every alias commits. This is
  // what prevents the seed from creating an alias a newly-direct customer name shadows.
  if (options.write) await lockPayerCustomerNamespace(tx);

  const customers = await tx.customer.findMany({
    where: { orgId },
    select: { id: true, name: true },
  });
  const nameOf = new Map(customers.map((c) => [c.id, c.name]));
  // Plan against DIRECT customer names only (not the alias-overlaid map): a family's
  // ambiguity must be judged on the org's real customers, never on rows a previous seed
  // pass wrote — otherwise the second run reasons about its own output.
  const plan = planPayerFamilySeed(customerNameKeyMap(customers));

  const rows: SeedRowOutcome[] = [];
  let created = 0;
  let existing = 0;
  let conflicts = 0;
  for (const row of plan.rows) {
    const customerName = nameOf.get(row.customerId) ?? "";
    if (!options.write) {
      rows.push({ ...row, customerName, result: "planned" });
      continue;
    }
    const outcome = await learnPayerAlias(tx, orgId, {
      normalizedKey: row.normalizedKey,
      customerId: row.customerId,
      // NULL actor: no human typed this one. The 'seed' source is what distinguishes a
      // translated constant from an alias an operator taught on a card.
      createdByUserId: null,
      source: PAYER_ALIAS_SOURCE.seed,
    });
    if (outcome.result === "created") created += 1;
    else if (outcome.result === "exists") existing += 1;
    // A key a HUMAN already pointed at a different customer. The human's row wins — the
    // seed never overwrites — but lumping this into "exists" (what the old string API did)
    // would hide a real disagreement between the constant and the tenant's own teaching.
    else conflicts += 1;
    rows.push({
      ...row,
      customerName,
      result: outcome.result,
      ...(outcome.result === "conflict" ? { existingCustomerId: outcome.existingCustomerId } : {}),
    });
  }

  return {
    orgId,
    write: options.write,
    customers: customers.length,
    rows,
    created,
    existing,
    conflicts,
    skipped: plan.skipped,
  };
}

/**
 * Seed one org. All work runs inside ONE withOrg transaction: the alias table is RLS-governed,
 * so a bare query would see (and write) nothing (C-1).
 */
export async function seedPayerAliasesForOrg(
  orgId: string,
  options: { write: boolean }
): Promise<SeedPayerAliasResult> {
  return withOrg(orgId, (tx) => seedPayerAliasesInTx(tx, orgId, options));
}

/** One human-readable line per family the seed refused, naming the family and the reason.
 *  Printed by the CLI so a run that wrote nothing still says WHY, by name. */
export function formatSkips(result: SeedPayerAliasResult): string[] {
  return result.skipped.map(
    (s) =>
      `[${result.orgId}] skipped family [${s.family.join(", ")}] — ${
        s.reason === "no-customer"
          ? "no member is a customer of this org (nothing to alias to)"
          : `${s.customerIds.length} different customers match (${s.customerIds.join(", ")}) — a human must decide`
      }`
  );
}
