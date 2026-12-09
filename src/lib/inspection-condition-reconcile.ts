/**
 * Reconciling the phase's condition marks WITH the signature (defect F6).
 *
 * The failure this exists to close, read from the code before it was written:
 *
 *   1. The driver removes mark M before signing. `removeConditionMark` legally
 *      passes `assertUnsigned`, tombstones M and queues `delete-damage`.
 *   2. That delete takes a transient 5xx. `classifySyncFailure` makes it
 *      `retryable` with `nextAttemptAt = +1s`, and the run CONTINUES.
 *   3. `sign-inspection` is next. `nextEligibleCommand`'s barrier deliberately
 *      EXCLUDES `delete-damage` — a permanently stuck delete must never cost
 *      the driver a signature — so the sign posts with M still in the database.
 *   4. The delete's retry now meets the post-sign seal: 409 "This phase has
 *      already been signed", no `code`, which `classifySyncFailure` maps to
 *      `blocked` — terminal for the life of the install.
 *
 * The signed bill of lading permanently carries a mark the driver removed and
 * neither signer saw, the device shows it removed, and the compensating write
 * is stranded with nothing left that can retire it. `replaceConditionMark`'s
 * sent-branch has the same shape: the replacement upload IS barriered, the
 * retiring delete is not, so BOTH the wrong mark and the corrected one print.
 *
 * The cure is to stop treating the removal as a separate write that races the
 * seal. The sign request DECLARES which marks the device retired before the
 * signature, and the server applies that removal inside the SAME transaction as
 * the transition. After it commits, the phase is sealed and the ordinary 409
 * semantics are unchanged; the barrier rationale survives intact, because with
 * the declaration a stuck delete now costs nothing at all.
 *
 * WHY THE DECLARATION NAMES WHAT WAS REMOVED, NOT WHAT IS LIVE.
 *
 * The obvious shape — declare the live set, delete every server row absent from
 * it — was rejected on a measurement, not a preference. Two surfaces write
 * marks to ONE inspection+phase: this native outbox, and the public web capture
 * page (`src/components/inspect/damage-section.tsx` POSTs the same route with
 * no `clientMutationId`). The device NEVER hydrates `damages` from the server —
 * `store.ts` seeds `damages: []` and only the outbox writes remoteIds — so a
 * mark a consignee entered through the web link is invisible to the phone. A
 * live-set declaration would silently DELETE that consignee's delivery
 * exception the moment the driver signed from the app: destroying one party's
 * evidence to fix another's stranded delete. Naming the removals bounds the
 * instruction to rows this device demonstrably created and the driver
 * demonstrably retired, and it fixes F6 identically.
 *
 * NOTHING HERE MAY REFUSE A SIGNATURE. That is the same law the barrier
 * exclusion encodes. A malformed or unrecognised declaration degrades to the
 * legacy path (reconcile nothing) instead of turning a satisfiable payload
 * problem into a 4xx, which `classifySyncFailure` would make terminal and which
 * would cost the driver the signature this whole slice exists to protect.
 */
import type { Db } from "@/lib/inspection-core";
import type { InspectionPhase } from "@/lib/inspection-shared";

/**
 * The parsed declaration.
 *
 * Three states, and the middle one is load-bearing: a client that sent nothing
 * (every binary older than this build, plus the web capture page) must behave
 * EXACTLY as it did before, and that is a different fact from a client that
 * declared something this server could not read.
 */
export type DeclaredRemovedMarks =
  | { declared: false }
  | { declared: true; unreadable: true }
  | { declared: true; unreadable: false; ids: string[] };

/**
 * A generous ceiling on how many removals one signature may carry.
 *
 * Not a validation the driver can fail. The applied set is intersected with the
 * phase's live rows, which `INSPECTION_DAMAGE_CAP` already bounds at 100, so
 * this only stops an absurd body from being parsed — and going OVER it is
 * treated as unreadable (reconcile nothing), never as a refusal.
 */
const DECLARED_REMOVED_CAP = 1_000;

/**
 * Read the multipart field, as a string, into the declaration.
 *
 * A JSON array rather than repeated form fields, because "the device removed
 * nothing" and "the device does not speak this contract" have to stay
 * distinguishable, and repeated fields collapse both to zero entries.
 *
 * Pure and exported: the sign route has no test file of its own, so a parser
 * left inline there is reachable only through a full multipart request.
 */
export function parseDeclaredRemovedMarks(
  raw: unknown
): DeclaredRemovedMarks {
  if (raw === null || raw === undefined) return { declared: false };
  if (typeof raw !== "string") return { declared: true, unreadable: true };
  const trimmed = raw.trim();
  if (trimmed.length === 0) return { declared: false };
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return { declared: true, unreadable: true };
  }
  if (!Array.isArray(parsed) || parsed.length > DECLARED_REMOVED_CAP) {
    return { declared: true, unreadable: true };
  }
  const ids: string[] = [];
  for (const entry of parsed) {
    // One bad entry poisons the whole declaration rather than being skipped.
    // Silently dropping it would apply a PARTIAL removal the device never
    // asked for, and a partial legal-document edit is worse than none.
    if (typeof entry !== "string" || entry.trim().length === 0) {
      return { declared: true, unreadable: true };
    }
    if (!ids.includes(entry)) ids.push(entry);
  }
  return { declared: true, unreadable: false, ids };
}

/**
 * What `DELETE /api/inspect/damage` answers, given the two facts it reads under
 * the order lock. EXISTENCE IS ASKED FIRST, and the order is the entire fix.
 *
 * Before this, the route refused on the seal before it ever looked for the row,
 * so a delete whose mark the SIGN transaction had already reconciled away was
 * told "this phase has already been signed" — a bare 409, no `code`, which
 * `classifySyncFailure` maps to `blocked` and `claimCommand` then refuses for
 * the life of the install. The device kept permanent failed-command residue for
 * a mark the server no longer held, and the driver had no control that could
 * clear it.
 *
 * Answering `missing` costs the seal nothing: a row that is already gone cannot
 * be mutated, so there is nothing left for the seal to protect. The genuinely
 * post-sign removal — a mark that STILL EXISTS on a signed phase — is the
 * `signed` branch, unchanged, and it stays terminal because that is the seal
 * doing its job.
 *
 * A pure four-case table, because the route has no test file and the ordering
 * is the whole claim: inline, the only way to reach it is a full HTTP request
 * against a signed inspection.
 */
export function damageDeleteOutcome(input: {
  exists: boolean;
  sealed: boolean;
}): "missing" | "signed" | "delete" {
  if (!input.exists) return "missing";
  if (input.sealed) return "signed";
  return "delete";
}

export interface ConditionReconciliation {
  /**
   * How many marks this phase will hold once the signature commits.
   *
   * The attestation belt in `signPickup`/`signDelivery` reads THIS, never the
   * raw row count. Reading the pre-reconciliation count would null the clean
   * claim of the honest driver who recorded a mark by mistake, removed it, and
   * then reported no damage — leaving a signed document carrying neither the
   * mark nor the attestation, which is the least truthful of the three
   * possible records.
   */
  effectiveMarks: number;
  /** Server ids to delete with the signature. Always a subset of the live set. */
  removeIds: string[];
}

/**
 * PURE. Given the phase's live server ids and the device's declaration, what
 * survives the signature and what goes with it.
 *
 * An id the device declared that the server does not hold is a NO-OP, not an
 * error: it means the delete already landed and only its acknowledgement was
 * lost, which is precisely the state the declaration is asking for. Refusing
 * there would strand a signature on a request whose intent is already
 * satisfied — `deleteDamage` in the mobile transport reaches the same
 * conclusion about `damage_not_found`, and for the same reason.
 */
export function reconcileConditionMarks(input: {
  liveIds: readonly string[];
  declared: DeclaredRemovedMarks;
}): ConditionReconciliation {
  const live = input.liveIds;
  if (!input.declared.declared || input.declared.unreadable) {
    return { effectiveMarks: live.length, removeIds: [] };
  }
  const requested = new Set(input.declared.ids);
  const removeIds = live.filter((id) => requested.has(id));
  return { effectiveMarks: live.length - removeIds.length, removeIds };
}

/**
 * Apply the removal, mirroring `DELETE /api/inspect/damage` exactly.
 *
 * Measured, not assumed: that route HARD-DELETES (`inspectionDamage.deleteMany`)
 * — `InspectionDamage` carries no status, void or deletedAt column — and it
 * UNLINKS the mark's close-up photos first rather than deleting them. Both
 * halves are required. The `damageId` foreign key is ON DELETE NO ACTION
 * (SET NULL would null `orgId` too and raise a not-null violation), so deleting
 * a mark that still has a close-up would 500; and the driver did take those
 * photos, so captured evidence is never destroyed as a side effect of retiring
 * the mark it was attached to.
 *
 * Every write is scoped to org + inspection + phase, so a declaration cannot
 * reach a row outside the token's own phase even if an id from another
 * inspection were declared.
 */
export async function removeReconciledConditionMarks(
  orgId: string,
  inspectionId: string,
  phase: InspectionPhase,
  ids: readonly string[],
  tx: Db
): Promise<void> {
  if (ids.length === 0) return;
  const damageIds = [...ids];
  await tx.inspectionPhoto.updateMany({
    where: { orgId, inspectionId, phase, damageId: { in: damageIds } },
    data: { damageId: null },
  });
  await tx.inspectionDamage.deleteMany({
    where: { id: { in: damageIds }, orgId, inspectionId, phase },
  });
}

/**
 * The sign audit row's record of a reconciliation, or nothing.
 *
 * Emitted only when the client DECLARED, so an ordinary signature's audit row —
 * and every signature from a binary older than this build — stays byte-identical
 * to what it was. `removed` carries the ids rather than a count because they are
 * the evidence: an investigator asking why the document has no mark for a
 * vehicle the driver described needs the row that says which id left and when.
 *
 * An `unreadable: true` row is the one signal that a client shipped a broken
 * declaration. It has to be recorded somewhere, because the fail-safe is silent
 * by design — the signature succeeds, and without this the degradation back to
 * F6 would leave no trace anywhere.
 */
export function reconciliationAuditFragment(
  declared: DeclaredRemovedMarks,
  removeIds: readonly string[]
): { conditionMarksRemoved?: { declared: number | "unreadable"; removed: string[] } } {
  if (!declared.declared) return {};
  return {
    conditionMarksRemoved: {
      declared: declared.unreadable ? "unreadable" : declared.ids.length,
      removed: [...removeIds],
    },
  };
}
