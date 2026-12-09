import "server-only";
import type { Prisma } from "@prisma/client";

/**
 * The ONE per-org counter every human-facing document number in this repo
 * mints from (coordinator addendum, Wave B): the `AppConfig` row keyed
 * `<family>_seq:<bucket>:<orgId>` bumped by ONE atomic
 * `INSERT … ON CONFLICT DO UPDATE … RETURNING` — the contract
 * `src/lib/invoice.ts:193-207` (INV-) and `src/lib/trips/trip-number.ts`
 * (TRP-) each hand-wrote. Declared once here (C-17) so a third family
 * (claims today, accidents in tree 3) cannot copy the statement with a
 * subtly different COALESCE and double-allocate a number.
 *
 * What this function DOES: one statement, one bumped integer, never a
 * read-then-write gap. Under contention two callers serialize on the row
 * lock the UPDATE takes and each receives a distinct value.
 *
 * What it deliberately does NOT do, because those belong to the CALLER:
 *   - Idempotent replay. A burned number is legal (gaps are fine, invoice.ts
 *     :186-189); the caller answers a replayed request from ITS OWN
 *     idempotency key (Claim.createRequestId, Financials.invoiceStatus)
 *     BEFORE calling this, so the counter is bumped at most once per real
 *     create plus once per lost race.
 *   - SAVEPOINT isolation. The caller's INSERT (not this statement) is what
 *     can raise a unique violation, and the caller wraps THAT in a savepoint
 *     (claims/claim.ts, the D-2026-0829-2 idiom) so the losing racer's
 *     transaction stays usable for the re-read.
 *   - Lock order. This takes ONLY the AppConfig row lock, AFTER the caller
 *     took whatever domain lock its §5.0 order names (claims: the Order lock
 *     via lockInspectionOrder, then the counter). It never asks for a
 *     domain row itself, so it cannot form a cycle with any writer that
 *     locks domain rows first.
 *
 * `id` + `updatedAt` are NOT NULL with no DB default on AppConfig (Prisma
 * fills them app-side), so the raw INSERT supplies both; ON CONFLICT only
 * touches value + updatedAt so a re-bump keeps the original row.
 */
export async function allocateSequenceNumber(
  tx: Prisma.TransactionClient,
  key: string
): Promise<number> {
  if (!key || key.length > 200) {
    throw new Error("allocateSequenceNumber: key must be a non-empty string ≤ 200 chars");
  }
  const rows = await tx.$queryRaw<Array<{ value: string }>>`
    INSERT INTO "AppConfig" ("id", "key", "value", "isSecret", "updatedAt")
    VALUES (gen_random_uuid()::text, ${key}, '1', false, now())
    ON CONFLICT ("key") DO UPDATE
      SET "value" = ((COALESCE(NULLIF("AppConfig"."value", ''), '0'))::int + 1)::text,
          "updatedAt" = now()
    RETURNING "value"`;
  const next = Number(rows[0]?.value);
  if (!Number.isSafeInteger(next) || next < 1) {
    throw new Error(`Sequence counter ${key} returned an invalid value`);
  }
  return next;
}

/** `YYYYMM` of `d` in UTC — the monthly bucket invoice numbers use
 *  (invoice.ts:26-28). Exported so every family buckets identically. */
export function monthBucket(d: Date): string {
  return `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}
