/**
 * THE CLOSURE VERIFIER'S GUARDED WRITES + DURABLE REPORT — split out of
 * `./closure-verifier.ts` at the 600-LOC ceiling (`docs/ENGINEERING_STANDARDS.md`
 * "Limits"), on the same seam `./command-rows.ts`/`./command-store.ts` already
 * split on: orchestration (what to do, and to whom) stays in the parent module;
 * the actual guarded statements — and the "branch on the affected-row count"
 * discipline every one of them follows — live together here, so that rule is
 * auditable at a glance instead of scattered.
 *
 * See `./closure-verifier.ts`'s own header for the full D3/D4 contract this
 * module implements; this file's comments cover only the WRITE-specific
 * mechanics (the P2002 savepoint dance, the report bucket's overwrite
 * semantics).
 */
import "server-only";

import { withOrg } from "@/lib/with-org";
import { captureError } from "@/lib/observe";
import { logActionCritical } from "@/lib/audit-critical";
import { systemActor } from "@/lib/audit";
import { isUniqueViolation } from "@/lib/prisma-errors";
import type { Prisma as PrismaNS } from "@prisma/client";
import { hourFloorUTC } from "./signals";
import type { ClosureObservation } from "./closure-observers";
import type { InboxClosureItemRow } from "./command-rows";
import type { InboxClosureVerifierMode } from "./closure-verifier-mode";

const CLOSURE_VERIFIER_LABEL = "inbox-closure-verify";

// ---------------------------------------------------------------------------
// The guarded writes
// ---------------------------------------------------------------------------

/** @returns true only when THIS call's `updateMany` matched exactly one row —
 *  the same "branch on the count" discipline every guarded write in this repo
 *  follows (`./command-store.ts`'s own header). A count of 0 means the item
 *  moved out of `Open` under the sweep (a real decision claimed it) and is
 *  reported as `lostRace`, never clobbered. Open→Resolved can NEVER collide
 *  with either partial unique — both exclude `Resolved` rows from their slot,
 *  so this transition only ever REMOVES an index entry, never adds one. */
export async function autoResolveOpenItem(
  tx: PrismaNS.TransactionClient,
  orgId: string,
  item: InboxClosureItemRow,
  observation: ClosureObservation,
  now: Date
): Promise<boolean> {
  const updated = await tx.inboxItem.updateMany({
    where: { orgId, id: item.id, state: "Open" },
    data: {
      state: "Resolved",
      executionState: "Verified",
      outcomeCode: "observed_satisfied",
      outcomeRef: observation.outcomeRef,
      observedAt: now,
      observedState: observation.observedState as PrismaNS.InputJsonValue,
      outcomeVerifiedAt: now,
      resolvedAt: now,
    },
  });
  if (updated.count !== 1) return false;

  await logActionCritical(
    systemActor(orgId, CLOSURE_VERIFIER_LABEL),
    {
      action: "inbox.closure_verifier.auto_resolve",
      entityType: "InboxItem",
      entityId: item.id,
      changes: {
        after: {
          kind: item.kind,
          outcomeCode: "observed_satisfied",
          outcomeRef: observation.outcomeRef,
          observerOutcomeCode: observation.outcomeCode,
          reason: observation.reason,
        },
      },
    },
    tx
  );
  return true;
}

/** Fixed savepoint name: safe because this function's savepoint is always
 *  fully RELEASEd or ROLLED BACK before it returns, so a later call in the
 *  SAME transaction never finds one still open (`fireAlarm`'s own comment on
 *  the identical pattern in `./pipeline-alarms.ts`). */
const REOPEN_SAVEPOINT = "closure_reopen";

export type ReopenOutcome = "reopened" | "slot_taken" | "lost_race";

/**
 * UNCONDITIONAL, per §7: it does not matter whether the item was resolved by
 * a human decision, the executor's own observe-before-resolve path, or an
 * earlier auto-resolve from THIS module — a positive contradiction reopens it,
 * UNLESS a live sibling already holds this item's dedupe/source slot
 * (`./closure-verifier.ts`'s header, HOLD review finding #1), in which case
 * the state flip is refused and the contradiction is stamped instead
 * (`"slot_taken"`).
 *
 * BOTH hand-written partial uniques (`InboxItem_open_dedupe_unique`,
 * `InboxItem_open_source_unique`) exclude `Resolved` rows from their slot —
 * by DESIGN, a resolved item can share a `(sourceType, sourceId)` or
 * `(sourceAgent, dedupeKey)` with a currently OPEN sibling. Flipping this
 * row's `state` back to `Open` therefore INSERTS it into that slot, and a
 * live sibling raises P2002 — caught below, SAVEPOINT-wrapped, exactly the
 * `fireAlarm` pattern in `./pipeline-alarms.ts`.
 *
 * `resolvedAt` / `outcomeCode` / `outcomeVerifiedAt` are DELIBERATELY left
 * untouched on EVERY path: they are the historical record of what is being
 * contradicted, and overwriting them would erase the very fact a later reader
 * needs.
 *
 * THE AUDIT CALL ON EACH PATH IS OUTSIDE ITS OWN P2002 DETECTION (mirrors
 * `fireAlarm`'s own stated reason): a real audit failure must propagate, never
 * be swallowed as "already carded"/"slot taken".
 */
export async function reopenContradictedItem(
  tx: PrismaNS.TransactionClient,
  orgId: string,
  item: InboxClosureItemRow,
  observation: ClosureObservation,
  now: Date
): Promise<ReopenOutcome> {
  await tx.$executeRawUnsafe(`SAVEPOINT ${REOPEN_SAVEPOINT}`);
  try {
    const updated = await tx.inboxItem.updateMany({
      where: { orgId, id: item.id, state: "Resolved" },
      data: {
        state: "Open",
        executionState: "Unverified",
        observedContradictionAt: now,
        reopenedCount: { increment: 1 },
        driftReason: observation.reason,
      },
    });
    await tx.$executeRawUnsafe(`RELEASE SAVEPOINT ${REOPEN_SAVEPOINT}`);
    if (updated.count !== 1) return "lost_race";

    await logActionCritical(
      systemActor(orgId, CLOSURE_VERIFIER_LABEL),
      {
        action: "inbox.closure_verifier.reopen",
        entityType: "InboxItem",
        entityId: item.id,
        changes: {
          before: {
            state: "Resolved",
            outcomeCode: item.outcomeCode,
            resolvedAt: item.resolvedAt?.toISOString() ?? null,
          },
          after: {
            state: "Open",
            observerOutcomeCode: observation.outcomeCode,
            outcomeRef: observation.outcomeRef,
            reason: observation.reason,
          },
        },
      },
      tx
    );
    return "reopened";
  } catch (e) {
    if (!isUniqueViolation(e)) throw e;
    await tx.$executeRawUnsafe(`ROLLBACK TO SAVEPOINT ${REOPEN_SAVEPOINT}`);
  }

  // Reached only on the P2002 branch above — a live sibling holds this item's
  // dedupe/source slot. Stamp the contradiction WITHOUT moving `state`: this
  // statement changes no indexed column, so it cannot itself collide.
  const marked = await tx.inboxItem.updateMany({
    where: { orgId, id: item.id, state: "Resolved" },
    data: {
      observedContradictionAt: now,
      driftReason:
        `${observation.reason} — REOPEN BLOCKED: an open sibling already holds ` +
        `this item's dedupe/source slot`,
    },
  });
  if (marked.count !== 1) return "lost_race";

  await logActionCritical(
    systemActor(orgId, CLOSURE_VERIFIER_LABEL),
    {
      action: "inbox.closure_verifier.reopen_blocked",
      entityType: "InboxItem",
      entityId: item.id,
      changes: {
        after: {
          outcomeCode: "slot_taken",
          observerOutcomeCode: observation.outcomeCode,
          reason: observation.reason,
        },
      },
    },
    tx
  );
  return "slot_taken";
}

// ---------------------------------------------------------------------------
// The durable report (InboxSignal + a captureError-free structured log)
// ---------------------------------------------------------------------------

export interface ClosureVerifyReportCounts {
  readonly unobservableKind: number;
  readonly malformedObservation: number;
  readonly wouldAutoResolve: number;
  readonly autoResolved: number;
  readonly wouldReopen: number;
  readonly reopened: number;
  readonly reopenBlockedBySlot: number;
  readonly lostRace: number;
  readonly rowErrors: number;
}

/**
 * ONE hour bucket per call, OVERWRITTEN (never incremented) — the same write
 * shape `./signals.ts`'s `closeStream` uses for a bucket it is computing for
 * the first and only time. Deviation stated rather than hidden: unlike a
 * WINDOW-CLOSING stream, this bucket can legitimately be touched by MULTIPLE
 * calls within the same still-open hour (repeated tick-hook slices sharing
 * `streamKey`) — each write reports THAT CALL's own tally, so the persisted
 * row reflects the most recent pass, not a running total across the hour. This
 * is still strictly IDEMPOTENT in the sense that matters for D3: two identical
 * calls (same items, same verdicts) write the identical row, and — the
 * load-bearing guarantee — neither call can double-mutate or double-audit an
 * `InboxItem`, because the guarded `updateMany`s above only match a row still
 * in the state they expect.
 *
 * WRAPPED IN `withOrg` (HOLD review finding #6, was a bare `prisma.inboxSignal`
 * call) — `InboxSignal` is a tenant table under `FORCE ROW LEVEL SECURITY`;
 * the bare global client only "worked" because the local/CI role that ran this
 * code so far bypasses RLS. `./pipeline-health.ts`'s reads of the same table
 * already go through `withOrg`; this write now matches.
 */
export async function writeClosureVerifyReport(
  orgId: string,
  now: Date,
  mode: InboxClosureVerifierMode,
  streamKey: string,
  openScanned: number,
  resolvedScanned: number,
  truncated: boolean,
  circuitOpen: boolean,
  counts: ClosureVerifyReportCounts
): Promise<void> {
  const bucketStart = hourFloorUTC(now);
  const scannedCandidates = openScanned + resolvedScanned;
  const observedCount = counts.wouldAutoResolve + counts.wouldReopen;

  try {
    await withOrg(orgId, (tx) =>
      tx.inboxSignal.upsert({
        where: { orgId_streamKey_bucketStart: { orgId, streamKey, bucketStart } },
        create: {
          orgId,
          streamKey,
          bucketStart,
          observedCount,
          // No dollar figure is meaningful across a mix of item kinds — NULL,
          // never a fabricated 0 (C-5).
          observedAmountCents: null,
          scannedCandidates,
          zeroYieldCount: counts.unobservableKind,
          truncated,
        },
        update: {
          observedCount,
          observedAmountCents: null,
          scannedCandidates,
          zeroYieldCount: counts.unobservableKind,
          truncated,
        },
      })
    );
  } catch (e) {
    captureError(e, { scope: "inbox.closure_verify.signal_write", extra: { orgId, streamKey } });
  }

  // A captureError-free structured log line — this is a REPORT, not an error,
  // even in report mode (or a tripped circuit breaker) where every "would"
  // count above is exactly the point.
  console.info(
    `[inbox-closure-verify] org=${orgId} stream=${streamKey} mode=${mode} ` +
      `truncated=${truncated} circuitOpen=${circuitOpen} openScanned=${openScanned} ` +
      `resolvedScanned=${resolvedScanned} unobservableKind=${counts.unobservableKind} ` +
      `malformedObservation=${counts.malformedObservation} ` +
      `wouldAutoResolve=${counts.wouldAutoResolve} autoResolved=${counts.autoResolved} ` +
      `wouldReopen=${counts.wouldReopen} reopened=${counts.reopened} ` +
      `reopenBlockedBySlot=${counts.reopenBlockedBySlot} lostRace=${counts.lostRace} ` +
      `rowErrors=${counts.rowErrors}`
  );
}
