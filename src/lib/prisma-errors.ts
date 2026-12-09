/**
 * Shape-robust Prisma/Postgres error classification.
 *
 * Routes used to check `error.code === "P2002"/"P2003"` only. In prod (Neon
 * pooler + @prisma/adapter-pg) a constraint violation can surface UNMAPPED —
 * a raw Postgres error whose `.code` is the SQLSTATE ("23503"), not Prisma's
 * "P2003", with the native Postgres message. Observed live 2026-07-02:
 * DELETE /api/drivers threw `update or delete on table "Driver" violates
 * RESTRICT setting of foreign key constraint "Settlement_driverId_fkey"` and
 * the P2003-only check missed it, turning the intended 409 into a generic 500.
 * Locally the same operation maps to P2003, so e2e can't catch the gap.
 *
 * These predicates accept every shape we've seen: Prisma known-request codes,
 * raw SQLSTATE codes, codes nested in `cause` / `meta.driverAdapterError.cause`
 * chains, and — as the last resort — the Postgres message text.
 */

interface ErrNode {
  code?: unknown;
  message?: unknown;
  originalMessage?: unknown;
  cause?: unknown;
  meta?: { driverAdapterError?: { cause?: unknown } };
}

/** Collect code/message strings from the error and its nested causes (bounded). */
function probe(error: unknown): { codes: string[]; text: string } {
  const codes: string[] = [];
  const texts: string[] = [];
  const seen = new Set<unknown>();
  const queue: unknown[] = [error];
  while (queue.length > 0 && seen.size < 8) {
    const node = queue.shift();
    if (node === null || typeof node !== "object" || seen.has(node)) continue;
    seen.add(node);
    const e = node as ErrNode;
    if (typeof e.code === "string") codes.push(e.code);
    if (typeof e.message === "string") texts.push(e.message);
    if (typeof e.originalMessage === "string") texts.push(e.originalMessage);
    if (e.cause) queue.push(e.cause);
    if (e.meta?.driverAdapterError?.cause) queue.push(e.meta.driverAdapterError.cause);
  }
  return { codes, text: texts.join(" ") };
}

/** Unique-constraint violation: Prisma P2002 or Postgres SQLSTATE 23505. */
export function isUniqueViolation(error: unknown): boolean {
  const { codes, text } = probe(error);
  if (codes.includes("P2002") || codes.includes("23505")) return true;
  return /duplicate key value violates unique constraint/i.test(text);
}

/**
 * FK restrict/violation: Prisma P2003, Postgres SQLSTATE 23503
 * (foreign_key_violation) OR 23001 (restrict_violation). MEASURED
 * (D-2026-0830-1, C-66): a DELETE refused by an ON DELETE RESTRICT FK raises
 * 23503 on PostgreSQL 16 but 23001 on PostgreSQL 18 — production's major —
 * and Prisma 7 + the pg adapter surface it as a raw `code: "23001"` (no
 * P2003). Before 23001 was listed here the typed 409 on PG 18 rode ONLY on
 * the message regex below; a wrapped/localised message would have turned
 * the drivers-route 409 into a 500.
 */
export function isFkViolation(error: unknown): boolean {
  const { codes, text } = probe(error);
  if (codes.includes("P2003") || codes.includes("23503") || codes.includes("23001")) return true;
  return /violates (?:RESTRICT setting of )?foreign key constraint/i.test(text);
}

/**
 * CHECK-constraint violation: Postgres SQLSTATE 23514, Prisma's P2004 ("A
 * constraint failed on the database") for interpreted queries, or P2010
 * ("Raw query failed") wrapping a 23514 for `$executeRaw`/`$queryRaw` (panel
 * H2 / L5-F1 window). Used to classify a re-ADDed catalog CHECK narrowing
 * (compliance's `ComplianceDoc_catalog_check`) as a 422 the client can act
 * on, instead of an opaque 500, during the promotion window where old code
 * still computes a `docClass` the new CHECK no longer accepts.
 */
export function isCheckViolation(error: unknown): boolean {
  const { codes, text } = probe(error);
  if (codes.includes("23514") || codes.includes("P2004")) return true;
  if (codes.includes("P2010") && (/23514/.test(text) || /violates check constraint/i.test(text))) {
    return true;
  }
  return /violates check constraint/i.test(text);
}

/** PostgreSQL deadlock victim: SQLSTATE 40P01, including adapter-wrapped forms. */
export function isDeadlockDetected(error: unknown): boolean {
  const { codes, text } = probe(error);
  if (codes.includes("40P01")) return true;
  return /deadlock detected/i.test(text);
}

/** Exposed for unique-violation.ts's field mapping over the same shapes. */
export function errorText(error: unknown): string {
  return probe(error).text;
}
