import type { Prisma } from "@prisma/client";

/** The slice of a transaction client the lock needs — kept minimal so every
 *  caller's Db/tx flavor (withOrg tx, interactive tx) satisfies it. */
type Executor = Pick<Prisma.TransactionClient, "$executeRaw">;

/**
 * Serialize on an org-scoped string key for the rest of the current
 * transaction (pg_advisory_xact_lock — released automatically at COMMIT/
 * ROLLBACK, never leaks).
 *
 * MUST go through `$executeRaw`, never `$queryRaw`: pg_advisory_xact_lock
 * returns SQL `void`, and the Prisma driver-adapter stack (queryCompiler +
 * @prisma/adapter-pg, clientVersion 7.8.0) cannot deserialize a void column —
 * `$queryRaw` throws "Failed to deserialize column of type 'void'", which
 * 500'd every idempotent mobile write in production from 2026-07-29 until
 * this helper landed. `$executeRaw` only returns an affected-row count, so
 * nothing is deserialized. Pinned by advisory-lock.test.ts, which also scans
 * the source tree for regressions to the `$queryRaw` form.
 */
export async function takeAdvisoryXactLock(tx: Executor, key: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`;
}
