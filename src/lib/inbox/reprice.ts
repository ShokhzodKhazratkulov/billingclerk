/**
 * THE REPRICER — recompute `exposure*` across a tenant's inbox.
 *
 * SERVER-ONLY (C-8): reaches `withOrg` → `db` → `pg`.
 *
 * ------------------------------------------------------------------------
 * THE ONE RULE THIS FILE EXISTS TO OBEY (docs/INBOX_CONTRACT.md §1.3 / §4)
 * ------------------------------------------------------------------------
 * "Repricing writes `exposure*` AND NOTHING ELSE — never `version`, never
 * `sourceFingerprint`." `version` increments ONLY when `sourceFingerprint`
 * changes, because `version` is the CAS token every open decision on the owner's
 * screen holds: a background reprice that bumps it 409s all of them. The revised
 * plan calls this "the riskiest line in the whole program" and prescribes the
 * gate that guards it — `reprice.db.test.ts` seeds 500 items, reprices, and
 * asserts `max(version)` and EVERY `sourceFingerprint` are byte-identical.
 *
 * The `data` object below is therefore deliberately, visibly four keys wide.
 * Anything added to it that is not an `exposure*` column is a contract
 * violation, not a refactor.
 *
 * ------------------------------------------------------------------------
 * WHY IT WRITES EVERY SCANNED ROW INSTEAD OF SKIPPING UNCHANGED ONES
 * ------------------------------------------------------------------------
 * Two reasons, and the second is the load-bearing one:
 *
 *  1. `exposureAt` means "when this figure was computed". Skipping a row whose
 *     cents happen to match would leave a stale instant next to a fresh figure,
 *     so "we last looked at this yesterday" and "this has not changed since
 *     yesterday" would be indistinguishable.
 *  2. A skip-if-unchanged repricer makes the §1.3 GATE VACUOUS. Seeding 500
 *     items and asserting `max(version)` unchanged proves nothing if the run
 *     performed zero writes. The test must exercise 500 real UPDATEs against the
 *     real table for its claim to mean anything (C-20: a primitive that ships
 *     with zero real-database executions).
 *
 * ------------------------------------------------------------------------
 * THE BAND AND THE CENTS MOVE IN ONE STATEMENT
 * ------------------------------------------------------------------------
 * The migration hand-writes `CHECK (("exposureCents" IS NULL) = ("exposureBand"
 * = 1))`. Each row is updated by a SINGLE `UPDATE` that sets both columns, so
 * the constraint is evaluated once, on the coherent pair. A two-statement writer
 * would fail the CHECK on the first statement — which is the good outcome, and
 * exactly why the CHECK exists: a materialised band that disagrees with the
 * money it summarises puts an UNPRICED card at the top of a money-ranked queue.
 *
 * ------------------------------------------------------------------------
 * BATCHING
 * ------------------------------------------------------------------------
 * Keyset by `id ASC` — never `skip`/`take`, which re-walks the prefix and can
 * skip rows when the set shifts under the traversal. Each batch is its own
 * `withOrg` transaction because `withOrg`'s ceiling is 15s / 5s maxWait
 * (`src/lib/with-org.ts`), and a whole-tenant reprice in one transaction is the
 * same shape as the 47-row bulk approve owner ruling D5 forbids.
 */
import "server-only";

import { withOrg } from "@/lib/with-org";
import { deriveExposures, exposureBandFor, type ExposureSubject } from "./exposure";

/** Rows per transaction. Low enough to stay far under `withOrg`'s 15s ceiling. */
export const REPRICE_BATCH_SIZE = 100;

export interface RepriceResult {
  /** Rows read and repriced. */
  scanned: number;
  /** Rows whose stored `exposure*` figure actually DIFFERED before the write.
   *  Diagnostic only — every scanned row is written (see the header). */
  changed: number;
  /** Rows that ended the run priced (`exposureBand = 0`). */
  priced: number;
  /** Rows that ended the run unpriced — the §4 finding, never a zero. */
  unpriced: number;
  batches: number;
}

export interface RepriceOptions {
  batchSize?: number;
  /** The instant stamped into `exposureAt`. Injected so a test can pin it. */
  now?: Date;
}

/** Only the columns pricing reads plus the ones it writes. `version` and
 *  `sourceFingerprint` are NOT selected — this module has no reason to hold
 *  them, and not holding them is one more thing that cannot be written back. */
const REPRICE_SELECT = {
  id: true,
  evidenceId: true,
  financialsId: true,
  loadId: true,
  exposureCents: true,
  exposureBand: true,
  exposureBasis: true,
} as const;

export async function repriceInboxItems(
  orgId: string,
  options: RepriceOptions = {}
): Promise<RepriceResult> {
  const batchSize = options.batchSize ?? REPRICE_BATCH_SIZE;
  if (!Number.isInteger(batchSize) || batchSize < 1) {
    throw new Error(`repriceInboxItems: batchSize must be a positive integer, got ${batchSize}`);
  }
  const now = options.now ?? new Date();

  const result: RepriceResult = { scanned: 0, changed: 0, priced: 0, unpriced: 0, batches: 0 };
  let after: string | null = null;

  for (;;) {
    const batch = await repriceOneBatch(orgId, after, batchSize, now);
    if (batch.scanned === 0) break;

    result.scanned += batch.scanned;
    result.changed += batch.changed;
    result.priced += batch.priced;
    result.unpriced += batch.unpriced;
    result.batches += 1;
    after = batch.lastId;

    if (batch.scanned < batchSize) break;
  }

  return result;
}

interface BatchResult {
  scanned: number;
  changed: number;
  priced: number;
  unpriced: number;
  lastId: string | null;
}

async function repriceOneBatch(
  orgId: string,
  after: string | null,
  batchSize: number,
  now: Date
): Promise<BatchResult> {
  return withOrg(orgId, async (tx) => {
    const rows = await tx.inboxItem.findMany({
      // `orgId` is stated even though RLS already scopes `tx` — defence in
      // depth, never a substitute for the floor (with-org.ts's own rule).
      where: { orgId, ...(after === null ? {} : { id: { gt: after } }) },
      select: REPRICE_SELECT,
      orderBy: { id: "asc" },
      take: batchSize,
    });
    if (rows.length === 0) {
      return { scanned: 0, changed: 0, priced: 0, unpriced: 0, lastId: null };
    }

    const subjects: ExposureSubject[] = rows.map((row) => ({
      id: row.id,
      evidenceId: row.evidenceId,
      financialsId: row.financialsId,
      loadId: row.loadId,
    }));
    const priced = await deriveExposures(tx, orgId, subjects);

    let changed = 0;
    let pricedCount = 0;
    for (const row of rows) {
      const exposure = priced.get(row.id);
      if (exposure === undefined) {
        // deriveExposures returns an entry for EVERY subject, so this is
        // unreachable — and it throws rather than silently defaulting to a
        // price, because "we lost this row's answer" must never become "$0".
        throw new Error(`repriceInboxItems: no exposure derived for item ${row.id}`);
      }
      const band = exposureBandFor(exposure.cents);
      if (
        row.exposureCents !== exposure.cents ||
        row.exposureBand !== band ||
        row.exposureBasis !== exposure.basis
      ) {
        changed += 1;
      }
      if (band === 0) pricedCount += 1;

      await tx.inboxItem.update({
        // The tenant-composite key, not a bare `id`: a unique index is enforced
        // BELOW the RLS floor, so naming the tenant in the key is the same
        // defence the spine's own dedupe uniques take.
        where: { orgId_id: { orgId, id: row.id } },
        // FOUR KEYS. Every one an `exposure*` column. See the module header —
        // adding `version` or `sourceFingerprint` here is the defect §1.3 names.
        data: {
          exposureCents: exposure.cents,
          exposureBand: band,
          exposureBasis: exposure.basis,
          exposureAt: now,
        },
      });
    }

    return {
      scanned: rows.length,
      changed,
      priced: pricedCount,
      unpriced: rows.length - pricedCount,
      lastId: rows[rows.length - 1].id,
    };
  });
}
