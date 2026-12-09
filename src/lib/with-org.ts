/**
 * Tenant-scoped DB access for Row-Level Security (P3).
 *
 * RLS policies on data tables key on the Postgres GUC `app.current_org`
 * (deny-by-default: an unset GUC matches no rows → fail-closed). With a
 * connection POOL the GUC must bind to the exact connection a query runs on, so
 * we set it with `SET LOCAL` (via set_config(..., true)) inside an interactive
 * transaction and run the request's queries through that same `tx`.
 *
 * Usage (after requireOrgSession/requireRole resolves org.orgId):
 *   const loads = await withOrg(org.orgId, (tx) =>
 *     tx.load.findMany({ where: { orgId: org.orgId }, ... })
 *   );
 *
 * The app-layer where:{orgId} scoping STAYS as defense-in-depth; RLS is the
 * floor that catches a forgotten filter, not a replacement for it. Proven on
 * the live DB: no GUC → 0 rows, GUC set → only that org's rows, SET LOCAL
 * resets per-tx so a pooled connection never leaks one org's scope to the next.
 */
import prisma from "./db";
import type { Prisma } from "@prisma/client";

export interface WithOrgOptions {
  /**
   * Opt into one stable snapshot for a read-only, multi-statement projection.
   * Deliberately narrow: mutation workflows must retain the default READ
   * COMMITTED semantics documented below.
   */
  isolationLevel?: "RepeatableRead";
  /** Narrower budgets for deadline-driven maintenance work. The defaults stay
   * unchanged for normal request mutations. */
  timeoutMs?: number;
  maxWaitMs?: number;
}

/** Explicit GUC-scoped transaction for one org's queries. */
export async function withOrg<T>(
  orgId: string,
  fn: (tx: Prisma.TransactionClient) => Promise<T>,
  options: WithOrgOptions = {}
): Promise<T> {
  // Validate the orgId before it becomes the GUC value. set_config below is
  // already parameterized (injection-safe), so this is defense-in-depth, NOT the
  // injection guard. We fail LOUD on a bad orgId rather than letting an empty or
  // malformed value silently scope to deny-all (0 rows) — a clear error is far
  // easier to diagnose than a mystery "no data". The charset matches every orgId
  // the app generates today: cuid() (lowercase alphanumeric) plus the literal
  // "org_default" seed. ⚠️ If the org-id scheme ever changes (UUIDs with other
  // chars, a new prefix), widen this to match the generator or it will 500 every
  // request for the new ids.
  if (!orgId || !/^[a-zA-Z0-9_-]+$/.test(orgId)) {
    throw new Error(`withOrg: invalid orgId ${JSON.stringify(orgId)}`);
  }
  const timeout = options.timeoutMs ?? 15_000;
  const maxWait = options.maxWaitMs ?? 5_000;
  if (!Number.isFinite(timeout) || timeout <= 0) {
    throw new Error("withOrg: timeoutMs must be a positive finite number");
  }
  if (!Number.isFinite(maxWait) || maxWait <= 0) {
    throw new Error("withOrg: maxWaitMs must be a positive finite number");
  }
  return prisma.$transaction(
    async (tx) => {
      // set_config(name, value, is_local=true) === SET LOCAL, parameterized so the
      // value is never concatenated into SQL.
      await tx.$executeRaw`SELECT set_config('app.current_org', ${orgId}, true)`;
      return fn(tx);
    },
    // Override Prisma's defaults (5s timeout / 2s maxWait). withOrg now wraps
    // multi-statement spans (e.g. loads PUT: read+settle+update+audit; the
    // process-jobs claim batch), so the aggregate work can exceed 5s under a
    // slow-pooler moment and throw P2028 → a 500 where the old per-statement
    // code would merely have been slow. 15s gives headroom; maxWait 5s lets a
    // request wait a little longer for a free pooled connection before failing.
    //
    // ⚠️ isolationLevel is DELIBERATELY unset by default (Postgres READ
    // COMMITTED). The settlements route's FOR UPDATE row locks depend on it:
    // the LOSER of a lock wait must re-read the winner's COMMITTED row (fresh
    // per-statement snapshot) to see e.g. status=Finalized and no-op.
    // RepeatableRead would pin the loser to its pre-lock snapshot and silently
    // reintroduce the audit-#14 double-finalize double-draw. The sole opt-in is
    // for read-only multi-query projections such as MCP responses.
    {
      timeout,
      maxWait,
      ...(options.isolationLevel === undefined
        ? {}
        : { isolationLevel: options.isolationLevel }),
    }
  );
}
