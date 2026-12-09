/**
 * Condition capture (§7) — the durable half.
 *
 * Split out of repository.ts, which sits at the 600-LOC ratchet. Everything here
 * runs inside `mutateStore`, the store's single-writer queue, so a check and the
 * write it guards are never separated by another mutation (claimCommand runs in
 * the same queue).
 *
 * Three rules hold this together, each one paid for by a specific failure:
 *
 * 1. A mark's LOCAL id is stable for life. Editing re-mints the command, never
 *    the id, so `QueuedEvidence.conditionMarkId` can never point at a mark that
 *    no longer exists — an orphaned close-up is permanently ineligible, and the
 *    uploadsDone barrier turns one ineligible command into an inspection that
 *    can never be signed, silently, with a pending count that never drains.
 * 2. A command that has been ATTEMPTED is never deleted. claimCommand increments
 *    attempts before the network call, so a higher value means the server may
 *    hold a row whose response was lost. Re-sending under a new requestId puts
 *    both the wrong mark and the corrected one on the signed BOL.
 * 3. Removal never destroys captured evidence. Close-ups are UNLINKED, not
 *    deleted: the driver did take those photos.
 */
import {
  INSPECTION_DAMAGE_CAP,
  conditionsForbidCleanClaim,
  type DamageCode,
  type FrameViewValue,
} from '@billingclerk/shared/inspection-shared';

import { cleanClaimBlockedByConditions } from './options';

import {
  ensureCommand,
  findCommand,
  localId,
  mutateStore,
  normalizeSession,
  readStore,
  rearmSignCommand,
  releaseSettledRemovalBackoff,
  removeCommand,
  waitForStore,
} from './store';
import type {
  DurableInspectionSession,
  DurableStore,
  InspectionPhase,
  QueuedDamage,
} from './store';

/** A refusal the sheet shows to the driver as-is. */
export class ConditionMarkRejectedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConditionMarkRejectedError';
  }
}

export interface ConditionMarkInput {
  code: DamageCode;
  area?: string | null;
  note?: string | null;
  view?: FrameViewValue | null;
  x?: number | null;
  y?: number | null;
  /** LOCAL QueuedEvidence.id of the context photo. */
  anchorEvidenceId?: string | null;
}

/** Marks the driver and the counts can still see. */
export function liveConditionMarks(
  session: DurableInspectionSession
): QueuedDamage[] {
  return session.damages.filter((item) => !item.removedAt);
}

function assertUnsigned(session: DurableInspectionSession): void {
  // Gated on signedAt ALONE, deliberately not on finishQueuedAt. Nothing clears
  // finishQueuedAt and there is no un-finish path, so gating on it would refuse
  // the driver who taps Finish, walks around the nose and sees a cracked
  // headlamp — with no way to satisfy the refusal. The server agrees: its guard
  // is status-keyed and the signature has not posted.
  if (session.signedAt) {
    throw new ConditionMarkRejectedError(
      'This inspection is signed. Its condition report can no longer be changed.'
    );
  }
}

function assertMarkerCoherent(input: ConditionMarkInput): void {
  const present = [input.view, input.x, input.y].filter(
    (value) => value !== undefined && value !== null
  ).length;
  // The server rejects a partial trio outright, and that rejection is a 400 the
  // driver can never satisfy. Refuse it here, where it is still a bug we can
  // see, instead of at the wire where it is a dead command.
  if (present !== 0 && present !== 3) {
    throw new ConditionMarkRejectedError(
      'A condition marker needs a view and both coordinates, or none of them.'
    );
  }
}

function assertAnchorUsable(
  session: DurableInspectionSession,
  anchorEvidenceId: string | null
): void {
  if (!anchorEvidenceId) return;
  const anchor = session.evidence.find((item) => item.id === anchorEvidenceId);
  if (!anchor) {
    throw new ConditionMarkRejectedError('That context photo is no longer on this device.');
  }
  // Anchoring to a close-up would make the dependency chain cyclic: the mark
  // would wait on a photo that is itself waiting on a mark, and both commands
  // would sit ineligible forever.
  if (anchor.conditionMarkId) {
    throw new ConditionMarkRejectedError(
      'A condition mark can only be placed on a checklist photo.'
    );
  }
}

function newMark(id: string, input: ConditionMarkInput): QueuedDamage {
  return {
    id,
    code: input.code,
    area: input.area ?? null,
    note: input.note ?? null,
    view: input.view ?? null,
    x: input.x ?? null,
    y: input.y ?? null,
    anchorEvidenceId: input.anchorEvidenceId ?? null,
    removedAt: null,
    status: 'queued',
    attempts: 0,
    remoteId: null,
    error: null,
  };
}

/** True when nothing about this mark has ever left the device. */
function neverSent(store: DurableStore, session: DurableInspectionSession, id: string): boolean {
  const mark = session.damages.find((item) => item.id === id);
  if (!mark || mark.remoteId) return false;
  const command = findCommand(store, session.key, 'upload-damage', id);
  return !command || command.attempts === 0;
}

export async function enqueueConditionMark(
  session: DurableInspectionSession,
  input: ConditionMarkInput
): Promise<DurableInspectionSession> {
  return mutateStore((store) => {
    const current = store.sessions[session.key] ?? normalizeSession(session);
    assertUnsigned(current);
    assertMarkerCoherent(input);
    assertAnchorUsable(current, input.anchorEvidenceId ?? null);
    // Checked BEFORE the row exists and before any command is minted. A breach
    // discovered by the server is a 409, which classifies as blocked, which is
    // terminal — and "Save & mark another" on a hail-damaged car reaches 100.
    if (liveConditionMarks(current).length >= INSPECTION_DAMAGE_CAP) {
      throw new ConditionMarkRejectedError(
        `This vehicle already has ${INSPECTION_DAMAGE_CAP} condition marks for this phase.`
      );
    }
    const id = localId();
    const next = normalizeSession({
      ...current,
      damages: [...current.damages, newMark(id, input)],
      // The clean claim cannot survive an exception. A driver who marks one
      // mark then deletes it is back to "unstated" and must say what the truth
      // now is — `removeConditionMark` deliberately does NOT restore this.
      // Cleared here as well as forced to null server-side, because the two
      // guard different failures: this one keeps the DEVICE honest between now
      // and the signature, the server one does not trust the clear to arrive.
      conditionNoDamageAt: null,
      updatedAt: new Date().toISOString(),
    });
    store.sessions[session.key] = next;
    ensureCommand(store, next, 'upload-damage', id);
    // The send-time check refuses a sign with no marks and no attestation, and
    // it refuses with a plain Error, which is retryable with a backoff. The
    // driver has just satisfied it; make the next drain immediate.
    rearmSignCommand(store, next.key);
    return next;
  });
}

/**
 * Record that the driver reported no damage for this phase.
 *
 * A session scalar inside `mutateStore` — it mints no command, touches no mark
 * and moves no id. The fact travels on `sign-inspection`, which is rebuilt from
 * the FRESH session on every attempt, so the recorded attestation is by
 * construction the driver's state at the instant of signing.
 *
 * Refuses while a live mark exists. Not defensive tidiness: the server forces
 * the column to null when the phase has any damage row, so a session claiming
 * both would show the driver a clean claim that the document will not print.
 *
 * Refuses on a ticked visibility chip for the SAME reason, and it is a separate
 * layer from `canAttestNoDamage` on purpose. That predicate paints a button;
 * this one is the write. The button is a `.tsx` away in a package with no React
 * renderer, so nothing in this repository can prove it was drawn disabled —
 * making a disabled control the only defence is defect class C-2 exactly. The
 * refusal reads the session the STORE holds, not the one the caller passed, so
 * a screen holding a stale snapshot from before the chip was ticked cannot
 * launder a claim past it.
 */
export async function attestNoDamage(
  session: DurableInspectionSession
): Promise<DurableInspectionSession> {
  return mutateStore((store) => {
    const current = store.sessions[session.key] ?? normalizeSession(session);
    assertUnsigned(current);
    if (liveConditionMarks(current).length > 0) {
      throw new ConditionMarkRejectedError(
        'This vehicle has condition marks recorded. Remove them before reporting no damage.'
      );
    }
    if (conditionsForbidCleanClaim(current.conditions)) {
      // The SAME sentence the disabled button carries. Two different
      // explanations for one blocked control teaches the driver the app is
      // guessing, and this is the path a stale screen actually reaches.
      throw new ConditionMarkRejectedError(
        cleanClaimBlockedByConditions(current.conditions)
      );
    }
    const now = new Date().toISOString();
    const next = normalizeSession({
      ...current,
      conditionNoDamageAt: now,
      updatedAt: now,
    });
    store.sessions[session.key] = next;
    rearmSignCommand(store, next.key);
    return next;
  });
}

/**
 * The clean claim that SURVIVES an edit to this phase's condition chips.
 *
 * The other direction of `attestNoDamage`'s refusal, and the one that actually
 * bites: refusing the attest button only covers the driver who ticks the chip
 * FIRST. The real sequence in a yard is the reverse — report no damage at
 * 17:40, then remember it was pouring and tick Rain at 17:41 — and nothing
 * stood between that and a signed document asserting both.
 *
 * Modelled on the mark path exactly. `enqueueConditionMark` nulls the claim the
 * instant an exception is recorded, and `removeConditionMark` deliberately does
 * NOT restore it; the same asymmetry holds here. Unticking Rain does not
 * resurrect an attestation made before the driver remembered the weather — it
 * returns the vehicle to "unstated", and the driver says what the truth now is.
 * Restoring it would re-assert a claim from a moment the record has since
 * contradicted.
 *
 * PURE, and exported, because the caller is `saveSession` in `repository.ts` —
 * a screen-facing merge with no business rules of its own. A rule written
 * inline there would be reachable only through a store round trip; here it is
 * a table a node test can enumerate.
 */
export function attestationSurvivingConditions(input: {
  conditions: readonly string[];
  conditionNoDamageAt: string | null;
}): string | null {
  return conditionsForbidCleanClaim(input.conditions)
    ? null
    : input.conditionNoDamageAt;
}

/**
 * Edit a mark. Two branches, and which one runs is decided by whether the
 * original could already be on the server — never by convenience.
 */
export async function replaceConditionMark(
  session: DurableInspectionSession,
  id: string,
  input: ConditionMarkInput
): Promise<DurableInspectionSession> {
  return mutateStore((store) => {
    const current = store.sessions[session.key] ?? normalizeSession(session);
    assertUnsigned(current);
    assertMarkerCoherent(input);
    const mark = current.damages.find((item) => item.id === id && !item.removedAt);
    if (!mark) throw new ConditionMarkRejectedError('That condition mark is no longer here.');
    assertAnchorUsable(current, input.anchorEvidenceId ?? null);
    const now = new Date().toISOString();

    if (neverSent(store, current, id)) {
      // Nothing left the device, so there is no server row to reconcile. Keep
      // the id — every close-up keeps pointing at it — and re-mint the command
      // so the edited payload travels under a NEW clientMutationId. Re-sending
      // an edited payload under the OLD one is an idempotency collision, which
      // is a 409, which is terminal.
      const next = normalizeSession({
        ...current,
        damages: current.damages.map((item) =>
          item.id === id ? { ...newMark(id, input) } : item
        ),
        updatedAt: now,
      });
      store.sessions[session.key] = next;
      removeCommand(store, next.key, 'upload-damage', id);
      ensureCommand(store, next, 'upload-damage', id);
      return next;
    }

    // The original may exist on the server. Retire it through the outbox and
    // add a fresh mark beside it: two independent rows, two clientMutationIds,
    // no ordering constraint between them.
    const replacementId = localId();
    const next = normalizeSession({
      ...current,
      damages: [
        ...current.damages.map((item) =>
          item.id === id ? { ...item, removedAt: now } : item
        ),
        newMark(replacementId, input),
      ],
      // A close-up that has not been SENT yet follows the observation to its new
      // mark. One that has — landed, or in flight with its damageId already
      // resolved from the pre-claim snapshot — keeps its server link until the
      // delete clears it, so it unlinks locally rather than claiming a link the
      // wire will never carry. `upload-evidence` is the only carrier of
      // damageId, and its command is not re-minted here.
      evidence: current.evidence.map((item) => {
        if (item.conditionMarkId !== id) return item;
        const sent =
          item.remoteId !== null ||
          (findCommand(store, current.key, 'upload-evidence', item.id)?.attempts ?? 0) > 0;
        return { ...item, conditionMarkId: sent ? null : replacementId };
      }),
      updatedAt: now,
    });
    store.sessions[session.key] = next;
    ensureCommand(store, next, 'delete-damage', id);
    ensureCommand(store, next, 'upload-damage', replacementId);
    return next;
  });
}

export async function removeConditionMark(
  session: DurableInspectionSession,
  id: string
): Promise<DurableInspectionSession> {
  return mutateStore((store) => {
    const current = store.sessions[session.key] ?? normalizeSession(session);
    assertUnsigned(current);
    const mark = current.damages.find((item) => item.id === id && !item.removedAt);
    if (!mark) return current;
    const now = new Date().toISOString();
    // Unlink, never delete: the driver took those photos and they stay in the
    // evidence set as ordinary shots.
    const evidence = current.evidence.map((item) =>
      item.conditionMarkId === id ? { ...item, conditionMarkId: null } : item
    );

    if (neverSent(store, current, id)) {
      const next = normalizeSession({
        ...current,
        damages: current.damages.filter((item) => item.id !== id),
        evidence,
        updatedAt: now,
      });
      store.sessions[session.key] = next;
      removeCommand(store, next.key, 'upload-damage', id);
      return next;
    }

    const next = normalizeSession({
      ...current,
      damages: current.damages.map((item) =>
        item.id === id ? { ...item, removedAt: now } : item
      ),
      evidence,
      updatedAt: now,
    });
    store.sessions[session.key] = next;
    ensureCommand(store, next, 'delete-damage', id);
    return next;
  });
}

/**
 * Store hygiene, run at the top of every sync pass.
 *
 * A tombstone is retired once its delete has landed, and also once its own
 * upload has ended `blocked` — a blocked upload never reached the database, so
 * there is nothing to delete and the delete command would otherwise wait on a
 * remoteId that can never arrive.
 */
export function settleRemovedMarks(store: DurableStore): number {
  let settled = 0;
  for (const session of Object.values(store.sessions)) {
    releaseSettledRemovalBackoff(store, session.key);
    const retire = new Set<string>();
    for (const mark of session.damages) {
      if (!mark.removedAt) continue;
      const upload = findCommand(store, session.key, 'upload-damage', mark.id);
      const remove = findCommand(store, session.key, 'delete-damage', mark.id);
      // "blocked" alone does NOT prove the row never reached the database.
      // Attempt 1 can commit and lose its response (retryable), and attempt 2
      // then take the 4xx that blocks — retiring there deletes the local trace
      // of a mark the server still holds, and it prints on the signed BOL with
      // nothing left to delete it. Only a FIRST attempt that got a definitive
      // refusal proves nothing was written. An authentication block is never
      // terminal either: re-login resumes it, the retry replays under the same
      // requestId, and the delete then has its id.
      const neverReachedServer =
        !mark.remoteId &&
        upload?.status === 'blocked' &&
        upload.errorCode !== 'authentication_required' &&
        upload.attempts <= 1;
      if (remove?.status === 'done' || neverReachedServer) retire.add(mark.id);
    }
    if (retire.size === 0) continue;
    session.damages = session.damages.filter((mark) => !retire.has(mark.id));
    for (const [identity, command] of Object.entries(store.commands)) {
      if (
        command.sessionKey === session.key &&
        command.entityId !== null &&
        retire.has(command.entityId) &&
        (command.kind === 'upload-damage' || command.kind === 'delete-damage')
      ) {
        delete store.commands[identity];
        settled += 1;
      }
    }
  }
  return settled;
}

/**
 * Drop commands whose entity row is gone. `dependencyReady` fails CLOSED on a
 * missing row — sending a command whose payload cannot be built lands as a 422,
 * which is terminal — so an orphan would sit ineligible and, for an upload,
 * hold the uploadsDone barrier shut. Removing it is the only correct outcome:
 * the entity it describes does not exist.
 */
export function pruneOrphanCommands(store: DurableStore): number {
  let pruned = 0;
  for (const [identity, command] of Object.entries(store.commands)) {
    if (command.status === 'syncing' || command.status === 'done') continue;
    if (!command.entityId) continue;
    const session = store.sessions[command.sessionKey];
    if (!session) continue;
    const orphaned =
      (command.kind === 'upload-evidence' &&
        !session.evidence.some((item) => item.id === command.entityId)) ||
      ((command.kind === 'upload-damage' || command.kind === 'delete-damage') &&
        !session.damages.some((item) => item.id === command.entityId));
    if (!orphaned) continue;
    delete store.commands[identity];
    pruned += 1;
  }
  return pruned;
}

export interface ConditionSummary {
  marks: number;
  vehiclesWithMarks: number;
  /** Sessions on this device where the driver AFFIRMATIVELY reported no damage
   *  for this phase. Counted, never inferred: a session with zero marks is
   *  silence, and silence is what a vehicle nobody opened also looks like. */
  attestedVehicles: number;
  /** Sessions whose phase the driver actually SIGNED on this device. Used only
   *  for a legacy single-VIN load, which has no per-vehicle row for the server
   *  to report against. A signature is evidence of an inspection; the mere
   *  existence of a session is not. */
  signedVehicles: number;
}

/**
 * Condition marks recorded on THIS DEVICE for one load and phase.
 *
 * Deliberately reports marks ONLY. It does not say how many vehicles were
 * inspected, because a durable session is not evidence of an inspection — one
 * is persisted by the first photo, a single odometer digit, or one character of
 * a note. Counting sessions as inspections would let the closeout make the
 * clean claim after photo 1 of 8, which is the precise false claim this surface
 * exists to prevent. Whether a vehicle is inspected is the SERVER's answer
 * (`isVehicleSigned`), and the caller supplies it.
 *
 * `vehicleIds` scopes the walk to the load's CURRENT manifest, so a session left
 * behind by a vehicle dispatch has since swapped out cannot contribute marks —
 * or, worse, silently satisfy a count. Pass an empty list only for a legacy
 * single-VIN load, whose one implicit vehicle has no id to match.
 */
/**
 * The same marks, broken out per vehicle, for the Stop Workspace's rows.
 *
 * Same scoping law as `conditionSummaryForLoad` — a session whose vehicle is no
 * longer on the manifest contributes nothing — and the same refusal to treat a
 * session as evidence: this counts MARKS, never inspections. The legacy
 * single-VIN shape has no vehicle id to key on, so its marks are reported under
 * the LOAD's own id, which is the fallback `locallyAccountedVehicleIds` already
 * uses for the same manifest.
 */
export async function conditionMarkCountsByVehicle(
  loadId: string,
  phase: InspectionPhase,
  vehicleIds: readonly string[]
): Promise<Map<string, number>> {
  await waitForStore();
  const store = await readStore();
  const scope = new Set(vehicleIds);
  const counts = new Map<string, number>();
  for (const session of Object.values(store.sessions)) {
    if (session.loadId !== loadId || session.phase !== phase) continue;
    const key =
      session.vehicleId === null
        ? scope.size === 0
          ? loadId
          : null
        : scope.has(session.vehicleId)
          ? session.vehicleId
          : null;
    if (key === null) continue;
    counts.set(key, (counts.get(key) ?? 0) + liveConditionMarks(session).length);
  }
  return counts;
}

export async function conditionSummaryForLoad(
  loadId: string,
  phase: InspectionPhase,
  vehicleIds: readonly string[]
): Promise<ConditionSummary> {
  await waitForStore();
  const store = await readStore();
  const scope = new Set(vehicleIds);
  let marks = 0;
  let vehiclesWithMarks = 0;
  let signedVehicles = 0;
  let attestedVehicles = 0;
  for (const session of Object.values(store.sessions)) {
    if (session.loadId !== loadId || session.phase !== phase) continue;
    // An empty manifest is the legacy single-VIN shape: take every session for
    // the load. Otherwise a session only counts while its vehicle is still on
    // the load.
    if (scope.size > 0 && (session.vehicleId === null || !scope.has(session.vehicleId))) {
      continue;
    }
    const live = liveConditionMarks(session).length;
    marks += live;
    if (live > 0) vehiclesWithMarks += 1;
    if (session.signedAt !== null) signedVehicles += 1;
    // Counted in the SAME walk, and only when the claim is still coherent —
    // the clear on mark-add already nulls it, so this is the belt that keeps a
    // hand-written fixture from producing "1 mark, 1 clean vehicle".
    //
    // The conditions half of that belt is NOT hypothetical. `saveSession`
    // retracts the claim on any write from this build onward, but a session
    // that was attested and THEN had a chip ticked under the previous build is
    // already on devices in that incoherent state, and `normalizeSession`
    // deliberately back-fills nothing. The server refuses to record such a row
    // at signing; without this line the phone would go on telling the driver
    // the vehicle was reported clean while the document says otherwise.
    if (
      session.conditionNoDamageAt !== null &&
      live === 0 &&
      !conditionsForbidCleanClaim(session.conditions)
    ) {
      attestedVehicles += 1;
    }
  }
  return { marks, vehiclesWithMarks, signedVehicles, attestedVehicles };
}
