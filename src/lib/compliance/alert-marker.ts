import "server-only";
/**
 * THE writer for ComplianceAlertSent (spec §5.4, §13 D-4). Enforced as the
 * ONLY importer by the NO_DIRECT_COMPLIANCE_ALERT_WRITE lint selector
 * (eslint.config.mjs) and by compliance-alert-single-writer.test.ts.
 *
 * NO in-app caller exists yet (D-4: shipped now so the panel has a real
 * concurrency target while the tree is frozen; the writer's caller is the
 * gated email send path — RESEND_FROM, compliance-alerts/send.ts — a later
 * PR). Exercised only by compliance-alert-rearm.db.test.ts until then.
 */
import type { Prisma } from "@prisma/client";

/**
 * Returns true when THIS call is the one that claimed
 * (orgId, docVersionId, leadDays), false when another already had it. Called
 * INSIDE the caller's withOrg transaction; never opens its own.
 *
 * C-7: the unique index is the arbiter, not a read-then-write. A
 * findFirst-then-create pattern loses under READ COMMITTED — two scans in
 * flight both see no marker and both send. The INSERT races and exactly one
 * survives; the loser is told it lost, and the caller MUST NOT send on false.
 *
 * DEFECT_LOG D-2026-0829-2 (class C-7, recurring D-2026-0804-1): a plain
 * `create` + catch-23505 CANNOT implement "return false, caller continues"
 * inside an open Postgres transaction — a failed statement aborts the whole
 * transaction (25P02 on every later statement), which rolls back markers this
 * same call already wrote earlier in the loop and re-sends them next run.
 * `createMany({ skipDuplicates: true })` compiles to `INSERT ... ON CONFLICT
 * DO NOTHING`: no error, no aborted transaction, and the unique index remains
 * the sole arbiter of who won the race.
 *
 * ORDER (C-41 half of the argument): the caller writes the marker BEFORE the
 * send only if a duplicate send is worse than a missed one. For a renewal nag
 * it is the other way round — the marker goes in AFTER a definitive
 * acceptance, never before. This function therefore neither sends nor knows
 * about sending; it records.
 *
 * What this function must NEVER grow: a docId fallback, an "or the previous
 * version's marker" clause, or a cleanup that deletes markers when a version
 * is superseded (§13 D-5). Each is the C-87 defect written back in.
 */
export async function markComplianceAlertSent(
  tx: Prisma.TransactionClient,
  orgId: string,
  docVersionId: string,
  leadDays: number
): Promise<boolean> {
  const result = await tx.complianceAlertSent.createMany({
    data: [{ orgId, docVersionId, leadDays }],
    skipDuplicates: true,
  });
  return result.count === 1;
}

/**
 * Which of these (versionId, leadDays) pairs have ALREADY been announced — a
 * LOOKUP over the unique key, never a "latest marker" sort. Keys are
 * "<docVersionId>:<leadDays>".
 */
export async function alreadySentKeys(
  tx: Prisma.TransactionClient,
  orgId: string,
  docVersionIds: readonly string[]
): Promise<ReadonlySet<string>> {
  if (docVersionIds.length === 0) return new Set();
  const rows = await tx.complianceAlertSent.findMany({
    where: { orgId, docVersionId: { in: [...docVersionIds] } },
    select: { docVersionId: true, leadDays: true },
  });
  return new Set(rows.map((row) => `${row.docVersionId}:${row.leadDays}`));
}
