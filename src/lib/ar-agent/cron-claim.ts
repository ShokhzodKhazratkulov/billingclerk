import type { Prisma } from "@prisma/client";

/**
 * Per-org per-UTC-day idempotency claim for the ar-agent cron stage
 * (D-2026-0829-2, C-7 — third live instance found while adding
 * compliance-tx-error-swallow.test.ts). A plain `create` + catch-23505
 * cannot implement "claim, false on dup" inside an OPEN transaction — a
 * caught unique violation still leaves that transaction ABORTED (25P02 on
 * any later statement in the same `withOrg`). `createMany({ skipDuplicates:
 * true })` compiles to `INSERT ... ON CONFLICT DO NOTHING` and never raises,
 * so the claim can never poison the caller's transaction.
 *
 * Extracted (R2-F2) so the db test exercises this exact function instead of
 * a local re-implementation that could drift from `route.ts` unnoticed —
 * imports only `@prisma/client` TYPES, so it stays client/server-boundary
 * safe (C-8) to import from a route or a db test either way.
 */
export async function claimArAgentRun(
  tx: Prisma.TransactionClient,
  orgId: string,
  todayKey: string
): Promise<boolean> {
  const result = await tx.notificationLog.createMany({
    data: [{ orgId, kind: "ar-agent-cron", dedupeKey: todayKey }],
    skipDuplicates: true,
  });
  return result.count === 1;
}
