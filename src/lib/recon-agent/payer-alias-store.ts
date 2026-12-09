/**
 * Reconciliation agent — the SERVER side of payer aliases: the ONE place that reads the
 * CustomerPayerAlias table and the ONE place that writes it.
 *
 * SERVER-ONLY (db/with-org graph). The pure resolution + suggestion rules live in
 * payer-alias-resolve.ts so a client bundle can share the types (C-8).
 *
 * WHY one module for all three call sites. Payer resolution had THREE independent copies
 * (run.ts's matcher, intake-drafts.ts's evidence writer, llm-adjudicate.ts's candidate
 * builder) and they had already drifted: intake stored PaymentEvidence.customerId WITHOUT
 * family expansion while the matcher resolved WITH it, so the same payer string produced a
 * different customer depending on which path looked at it. All paths now call this helper;
 * PaymentEvidence.customerId remains only the intake-time audit snapshot, while run/decide
 * re-resolve the preserved payerLabel so later namespace changes cannot be bypassed by stale
 * derived data. One helper, one current answer.
 */
import "server-only";
import type { Prisma } from "@prisma/client";
import { applyPayerAliases, customerNameKeyMap } from "@/lib/recon-agent/payer-alias-resolve";
import { isUniqueViolation } from "@/lib/prisma-errors";

/** Provenance values for CustomerPayerAlias.source (mirrors the migration's CHECK). */
export const PAYER_ALIAS_SOURCE = {
  /** Written by scripts/seed-payer-aliases.ts from the code-side PAYER_FAMILIES constant. */
  seed: "seed",
  /** Learned from an operator accepting a payer suggestion on a recon card. */
  human: "human",
} as const;

/**
 * Freeze the Customer name namespace for the rest of the caller's transaction.
 *
 * A customer's normalized name outranks every alias, so a resolver mutation cannot truthfully
 * claim its effective winner while Customer INSERT/UPDATE/DELETE is free to change that winner
 * between the resolver read and commit. PostgreSQL Customer DML takes ROW EXCLUSIVE; SHARE is
 * compatible with other resolver readers but waits for (and then blocks) those writers.
 *
 * Every alias-writing workflow must acquire this lock BEFORE its final Customer snapshot. A
 * per-key advisory lock is insufficient because all independent Customer writers would also
 * have to participate.
 */
export async function lockPayerCustomerNamespace(tx: Prisma.TransactionClient): Promise<void> {
  await tx.$executeRaw`LOCK TABLE "Customer" IN SHARE MODE`;
}

/**
 * Build the org's payer-key → customerId map: every customer's own normalized name, then the
 * learned aliases overlaid (direct names win). Seed rows are also revalidated against this
 * same live Customer snapshot, so a later family-member customer cannot leave a stale family
 * expansion active. This is the ONE resolution the matcher, intake writer, and AI candidate
 * builder all use.
 *
 * Returns the customer list too, because the callers that need a payer SUGGESTION need the
 * same rows and re-reading them would be a second query for identical data.
 *
 * Must be called inside a withOrg transaction — the alias table is RLS-governed, and a bare
 * query would see zero rows (C-1).
 */
export async function loadPayerResolution(
  tx: Prisma.TransactionClient,
  orgId: string
): Promise<{
  byNameKey: Map<string, string>;
  customers: { id: string; name: string; quickPayFeePercent: number | null }[];
}> {
  const customers = await tx.customer.findMany({
    where: { orgId },
    select: { id: true, name: true, quickPayFeePercent: true },
  });
  const byNameKey = customerNameKeyMap(customers);
  const aliases = await tx.customerPayerAlias.findMany({
    where: { orgId },
    select: { normalizedKey: true, customerId: true, source: true },
  });
  // Prisma models comment-documented String unions as `string`; narrow the migration's
  // CHECK-constrained values here and fail closed if a drifted database ever returns another.
  const typedAliases = aliases.flatMap((alias) =>
    alias.source === PAYER_ALIAS_SOURCE.seed || alias.source === PAYER_ALIAS_SOURCE.human
      ? [{ ...alias, source: alias.source }]
      : []
  );
  applyPayerAliases(byNameKey, typedAliases);
  return { byNameKey, customers };
}

/**
 * The outcome of teaching one alias.
 *  - "created"  — a new row landed, or an obsolete seed row was atomically replaced by an
 *                 explicit human teaching for the same key.
 *  - "exists"   — this org already maps that payer key TO THE SAME customer (a repeat click,
 *                 a concurrent teach, or a row the seed already wrote). Nothing to do.
 *  - "conflict" — the key is already taken BY A DIFFERENT customer. The existing mapping is
 *                 never overwritten, and — this is the point of the third value — the caller
 *                 must NOT report success: telling an operator "linked to X" and writing an
 *                 audit row saying so, when the payer actually still resolves to Y, is a lie
 *                 the audit trail then preserves. `existingCustomerId` names the winner so
 *                 the message can be truthful.
 */
export type LearnAliasOutcome =
  | { result: "created" }
  | { result: "exists" }
  | { result: "conflict"; existingCustomerId: string };

/**
 * Write ONE learned alias. Idempotent by the (orgId, normalizedKey) unique index: a concurrent
 * or repeated teach hits 23505 and is REPORTED rather than thrown. A human row is NEVER
 * overwritten. The one deliberate precedence rule is that an explicit human teaching may
 * atomically replace a seed row: runtime can suppress a once-valid family seed after a second
 * family customer appears, and that dormant row must not prevent the human decision the
 * ambiguity now requires. On conflict we READ the winner so the caller reports truthfully.
 *
 * Savepoint-wrapped so the unique violation cannot poison the SURROUNDING transaction (the
 * decide path calls this inside the same tx as the card flip — same pattern as intake-drafts'
 * evidence insert and proposeCards' card insert).
 *
 * Writes no money and touches no Financials/AgentAction row. It only changes which broker a
 * future payer string resolves to, which changes which CARD gets cut — never a booking.
 */
export async function learnPayerAlias(
  tx: Prisma.TransactionClient,
  orgId: string,
  input: { normalizedKey: string; customerId: string; createdByUserId: string | null; source: string }
): Promise<LearnAliasOutcome> {
  await tx.$executeRaw`SAVEPOINT payer_alias_learn`;
  try {
    await tx.customerPayerAlias.create({
      data: {
        orgId,
        normalizedKey: input.normalizedKey,
        customerId: input.customerId,
        createdByUserId: input.createdByUserId,
        source: input.source,
      },
      select: { id: true },
    });
    await tx.$executeRaw`RELEASE SAVEPOINT payer_alias_learn`;
    return { result: "created" };
  } catch (e) {
    if (!isUniqueViolation(e)) throw e;
    await tx.$executeRaw`ROLLBACK TO SAVEPOINT payer_alias_learn`;
    // Read the row that won. Committed-read inside this tx: the winner committed before our
    // insert could conflict with it, so this always finds it. A row that vanished between the
    // conflict and this read (a delete racing us) reads as a plain "exists" — the safe answer,
    // because we then claim nothing about a customer we cannot name.
    const existing = await tx.customerPayerAlias.findFirst({
      where: { orgId, normalizedKey: input.normalizedKey },
      select: { id: true, customerId: true, source: true },
    });
    // A newly ambiguous family leaves its old seed row dormant at runtime. The row still owns
    // the unique key, so without this CAS an operator could never make the explicit choice the
    // resolver now requires. Only human-over-seed is allowed; seed-over-human remains a conflict.
    if (
      existing &&
      input.source === PAYER_ALIAS_SOURCE.human &&
      existing.source === PAYER_ALIAS_SOURCE.seed
    ) {
      const replaced = await tx.customerPayerAlias.updateMany({
        where: { id: existing.id, orgId, source: PAYER_ALIAS_SOURCE.seed },
        data: {
          customerId: input.customerId,
          createdByUserId: input.createdByUserId,
          source: PAYER_ALIAS_SOURCE.human,
        },
      });
      if (replaced.count === 1) {
        await tx.$executeRaw`RELEASE SAVEPOINT payer_alias_learn`;
        return { result: "created" };
      }
      // Another human won the seed-row CAS. Re-read that winner rather than reporting this
      // caller's target as linked.
      const winner = await tx.customerPayerAlias.findFirst({
        where: { orgId, normalizedKey: input.normalizedKey },
        select: { customerId: true },
      });
      await tx.$executeRaw`RELEASE SAVEPOINT payer_alias_learn`;
      if (winner && winner.customerId !== input.customerId) {
        return { result: "conflict", existingCustomerId: winner.customerId };
      }
      return { result: "exists" };
    }
    await tx.$executeRaw`RELEASE SAVEPOINT payer_alias_learn`;
    if (existing && existing.customerId !== input.customerId) {
      return { result: "conflict", existingCustomerId: existing.customerId };
    }
    return { result: "exists" };
  }
}
