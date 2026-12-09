import { completePtiCommandInStore } from './pti-command-completion';
import { currentActorScope } from '@/lib/actor-scope';
import {
  confirmSectionClear,
  type PtiAnswer,
  type PtiAnswers,
  type PtiPriorReviewRecord,
  type PtiTemplateSection,
  type PtiType,
} from './pti-domain';
import { ptiDraftHoldsWork } from './pti-draft-lifetime';
import { samePtiDraftEquipment } from './pti-draft-equipment';
import { recordZoneCleared, recordZoneEntered } from './pti-zone-contract';
import {
  draftKey,
  ensureCommand,
  isTerminalPtiCommand,
  isUnsentPtiCommand,
  mutateStore,
  ptiCommandIdentity,
  newDraft,
  readStore,
  waitForStore,
  type PtiCommand,
  type PtiDraft,
  type NewPtiDraftEquipment,
} from './pti-store';
import { deleteDraftInStore } from './pti-lifecycle';

export { subscribePtiStore, isTerminalPtiCommand, isUnsentPtiCommand } from './pti-store';
// Re-exported so `@/pti/pti-repository` stays the ONE import site for the
// durable PTI store, exactly as it was before the file was split. Callers do
// not need to know which half a write lives in.
export {
  discardAbandonedPtiDraft,
  discardDraftIfFullySynced,
  discardDraftKeyIfFullySynced,
  discardRefusedDraft,
  rearmPtiSubmit,
  restampPtiDraftShiftDay,
  resumePtiAuthenticationCommands,
  retirePtiDraft,
  startOverStalePtiDraft,
  type PtiRetireReason,
} from './pti-lifecycle';
export { enqueuePtiPhoto, removePtiPhoto, stagePtiSignature } from './pti-evidence';
export { resolvePtiOccurrenceConflict } from './pti-conflict-resolution';
export type {
  PtiCommand,
  PtiCommandKind,
  PtiCommandStatus,
  PtiDraft,
  PtiPhotoStatus,
  PtiQueuedPhoto,
} from './pti-store';

export async function activeDraft(type: PtiType): Promise<PtiDraft | null> {
  await waitForStore();
  const store = await readStore();
  const draft = store.drafts[draftKey(type)] ?? null;
  return draft && draft.retiredAt === null ? draft : null;
}

/**
 * Resumes the existing in-progress draft for `type`, or mints a fresh one.
 * "In progress" means `completedAt === null` — the driver has not yet queued
 * a submission. A previously submitted-but-unsynced draft is left alone
 * (never silently overwritten); the caller should show it as syncing rather
 * than let the driver start a second one.
 */
export async function startDraft(
  type: PtiType,
  templateId: string,
  clientMutationId: string,
  equipment?: NewPtiDraftEquipment
): Promise<PtiDraft> {
  return mutateStore((store) => {
    const key = draftKey(type);
    let existing: PtiDraft | undefined = store.drafts[key];
    const equipmentChanged = Boolean(existing && equipment && existing.truckId !== null && !samePtiDraftEquipment(existing, equipment));
    const contextChanged = Boolean(existing && equipment?.reportContext &&
      (JSON.stringify(existing.reportContext ?? { purpose: 'routine' }) !== JSON.stringify(equipment.reportContext) ||
        (existing.completedAt !== null && existing.shiftDate !== equipment.shiftDate)));
    if (existing && (equipmentChanged || contextChanged)) {
      if (existing.completedAt === null && ptiDraftHoldsWork(existing)) {
        throw new Error(`An unfinished inspection for ${existing.equipmentLabel ?? 'another rig'} is saved on this phone. Open Inspection history to resume or discard it before starting this inspection.`);
      }
      const own = Object.values(store.commands).filter((command) => command.draftKey === key);
      if (own.some((command) => command.status === 'syncing')) throw new Error('The saved inspection is sending. Wait for it before starting another.');
      if (existing.completedAt !== null) {
        // Retain signed evidence and its outbox together under a stable key.
        // Nothing is deleted, acknowledged, or assigned a fresh request ID.
        const retainedKey = `${key}:${existing.clientMutationId}`;
        store.drafts[retainedKey] = { ...existing, key: retainedKey };
        for (const command of own) {
          delete store.commands[ptiCommandIdentity(command)];
          const retained = { ...command, draftKey: retainedKey };
          store.commands[ptiCommandIdentity(retained)] = retained;
        }
        delete store.drafts[key];
      } else deleteDraftInStore(store, key);
      existing = undefined;
    }
    // A RETIRED draft is not resumed — it is the settled remains of the last
    // inspection of this type, and the driver is standing in front of a new
    // shift. Its address is the one the fresh draft needs, so it is deleted
    // here along with its commands and evidence.
    //
    // Deleting is safe by the time this runs: retirement only happens once the
    // submit is settled (acknowledged, or refused in a way that can never be
    // accepted), so the only rows lost are `upload-photo` attachments to a
    // record the server already holds — and a driver who has reached the start
    // of the NEXT inspection of the same type has, by definition, given the
    // previous one's photos every drain this app performs. Keeping them would
    // instead hold the new inspection's key hostage forever, which is the
    // defect this whole change exists to kill (C-72).
    if (existing && existing.retiredAt !== null) {
      // An UNFILED draft is a signed DVIR the server never received, and this
      // is the one path that can still remove one without the driver pressing
      // "Discard and start over" — they navigated past the Today card's "never
      // filed" row and started the next inspection instead. It is allowed
      // (the alternative is holding the new shift's key hostage) but it is not
      // silent: the office gets the same trace the reconcile writes.
      if (existing.unfiledAt !== null) {
        console.warn(
          '[pti-repository] replacing an UNFILED PTI draft — a signed inspection the server never received',
          { type, shiftDate: existing.shiftDate, unfiledAt: existing.unfiledAt }
        );
      }
      deleteDraftInStore(store, key);
      existing = undefined;
    }
    // Any existing draft is resumed as-is, whether it is still being
    // answered or already queued for submission — a driver never loses one
    // by re-entering the screen, and a submitted-but-unsynced draft is never
    // silently overwritten (the caller shows it as syncing instead).
    if (existing) {
      if (existing.completedAt === null && existing.truckId === null && equipment) {
        Object.assign(existing, {
          templateId,
          truckId: equipment.truckId,
          trailerId: equipment.trailerId,
          tripId: equipment.tripId,
          equipmentLabel: equipment.equipmentLabel,
          shiftDate: equipment.shiftDate,
          timeZone: equipment.timeZone,
          updatedAt: new Date().toISOString(),
        });
      } else if (
        existing.completedAt === null &&
        equipment &&
        existing.shiftDate !== equipment.shiftDate &&
        !ptiDraftHoldsWork(existing)
      ) {
        // An EMPTY unsigned draft carries no fact but its day, and the driver
        // is choosing equipment NOW: it takes today's shift day rather than
        // filing under the one it was minted on (C-85). A draft holding work
        // keeps its day — that is the driver's decision, made on the walk
        // screen, never here.
        Object.assign(existing, {
          shiftDate: equipment.shiftDate,
          timeZone: equipment.timeZone,
          updatedAt: new Date().toISOString(),
        });
      }
      return existing;
    }
    const draft = newDraft(type, templateId, clientMutationId, equipment);
    store.drafts[key] = draft;
    return draft;
  });
}

export async function confirmDraftSectionClear(
  draft: PtiDraft,
  section: PtiTemplateSection
): Promise<PtiDraft> {
  return mutateStore((store) => {
    const current = store.drafts[draft.key];
    if (!current) return draft;
    const next: PtiDraft = {
      ...current,
      answers: confirmSectionClear(section, current.answers),
      updatedAt: new Date().toISOString(),
    };
    store.drafts[draft.key] = next;
    return next;
  });
}

/** Replaces the whole answer map in ONE write — the walk's zone-level acts
 *  ("All clear", "Not applicable", a carried-forward prior report) each change
 *  many rows, and a relaunch between two per-row writes would leave a
 *  half-cleared zone. */
export async function saveDraftAnswers(
  draft: PtiDraft,
  answers: PtiAnswers
): Promise<PtiDraft> {
  return mutateStore((store) => {
    const current = store.drafts[draft.key];
    if (!current) return draft;
    const next: PtiDraft = {
      ...current,
      answers,
      updatedAt: new Date().toISOString(),
    };
    store.drafts[draft.key] = next;
    return next;
  });
}

/**
 * Persists the 396.13 review certification AND the answers it carried forward
 * in the same mutation. They are one decision: a stored review whose carried
 * defects were lost would certify a report today's inspection does not show.
 */
export async function saveDraftPriorReview(
  draft: PtiDraft,
  priorReview: PtiPriorReviewRecord,
  answers: PtiAnswers
): Promise<PtiDraft> {
  return mutateStore((store) => {
    const current = store.drafts[draft.key];
    if (!current) return draft;
    const next: PtiDraft = {
      ...current,
      priorReview,
      answers,
      updatedAt: new Date().toISOString(),
    };
    store.drafts[draft.key] = next;
    return next;
  });
}

/** Zone telemetry (spec §2, principle 7). Never a gate, so the walk screen
 *  fires it without awaiting and without a failure path. */
export async function recordDraftZoneTiming(
  draft: PtiDraft,
  zoneKey: string,
  event: 'entered' | 'cleared',
  at: string = new Date().toISOString()
): Promise<PtiDraft> {
  return mutateStore((store) => {
    // Telemetry may never resurrect a draft. Every other write here falls back
    // to the object it was handed, so a driver's answer survives a store that
    // is momentarily behind; a zone timing for a draft that has been deleted
    // (abandoned, discarded, replaced) is a measurement of nothing.
    const current = store.drafts[draft.key];
    if (!current) return draft;
    const next: PtiDraft = {
      ...current,
      zoneTimings:
        event === 'entered'
          ? recordZoneEntered(current.zoneTimings, zoneKey, at)
          : recordZoneCleared(current.zoneTimings, zoneKey, at),
      updatedAt: new Date().toISOString(),
    };
    store.drafts[draft.key] = next;
    return next;
  });
}

export async function saveDraftAnswer(
  draft: PtiDraft,
  sectionKey: string,
  itemKey: string,
  answer: PtiAnswer | null
): Promise<PtiDraft> {
  return mutateStore((store) => {
    const current = store.drafts[draft.key];
    if (!current) return draft;
    const key = `${sectionKey}::${itemKey}`;
    const nextAnswers = { ...current.answers };
    if (answer === null) delete nextAnswers[key];
    else nextAnswers[key] = answer;
    const next: PtiDraft = {
      ...current,
      answers: nextAnswers,
      updatedAt: new Date().toISOString(),
    };
    store.drafts[draft.key] = next;
    return next;
  });
}

export async function saveDraftFields(
  draft: PtiDraft,
  patch: Partial<Pick<PtiDraft, 'equipmentLabel' | 'odometer' | 'lat' | 'lng'>>
): Promise<PtiDraft> {
  return mutateStore((store) => {
    const current = store.drafts[draft.key];
    if (!current) return draft;
    const next: PtiDraft = {
      ...current,
      ...patch,
      updatedAt: new Date().toISOString(),
    };
    store.drafts[draft.key] = next;
    return next;
  });
}

/** Queues the exactly-once submission. Photo commands were already ensured
 *  when each photo was captured; the sync loop enforces that they only run
 *  after this command completes (submit-first, per the API contract). */
export async function queuePtiSubmission(
  draft: PtiDraft,
  location: { lat: number; lng: number } | null
): Promise<PtiDraft> {
  return mutateStore((store) => {
    // The submit edge mints a compliance record. It is never minted from a
    // caller's stale copy of a draft the store has deleted (C-86): that copy
    // carries the shift day the delete existed to retire.
    const current = store.drafts[draft.key];
    if (!current) {
      throw new Error(
        'This inspection is no longer on this phone. Start it again from Today.'
      );
    }
    if (!current.signatureUri) throw new Error('Sign this inspection before submitting.');
    const now = new Date().toISOString();
    const next: PtiDraft = {
      ...current,
      completedAt: current.completedAt ?? current.clientSignedAt ?? now,
      lat: location?.lat ?? current.lat,
      lng: location?.lng ?? current.lng,
      updatedAt: now,
    };
    store.drafts[draft.key] = next;
    ensureCommand(store, next, 'submit-inspection', null, next.clientMutationId);
    return next;
  });
}

export async function listDraftCommands(draftKeyValue: string): Promise<PtiCommand[]> {
  await waitForStore();
  const store = await readStore();
  return Object.values(store.commands)
    .filter((command) => command.draftKey === draftKeyValue)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

/** The UI's reader: a retired draft reads as absent. See `activeDraft`. */
export async function loadDraftByKey(draftKeyValue: string): Promise<PtiDraft | null> {
  await waitForStore();
  const store = await readStore();
  const draft = store.drafts[draftKeyValue] ?? null;
  return draft && draft.retiredAt === null ? draft : null;
}

/**
 * WHEN this type's inspection was last acknowledged by the server — the one
 * fact that survives the draft itself being collected. See
 * `PtiStore.lastAcknowledged`. Null means never, in this install's memory.
 */
export async function loadLastAcknowledgedPti(type: PtiType): Promise<string | null> {
  await waitForStore();
  const store = await readStore();
  return store.lastAcknowledged[type]?.acknowledgedAt ?? null;
}

/**
 * The SYNC loop's reader — retirement-blind, and it has to be.
 *
 * A retired draft still owns the `inspectionId` its queued `upload-photo`
 * commands post to and the on-disk paths of the files they send. Reading it
 * through `loadDraftByKey` would end the drain the instant the submit was
 * acknowledged and strand every photo of that inspection.
 */
export async function loadDraftForSync(draftKeyValue: string): Promise<PtiDraft | null> {
  await waitForStore();
  const store = await readStore();
  return store.drafts[draftKeyValue] ?? null;
}

export async function pendingDraftKeys(): Promise<string[]> {
  await waitForStore();
  const store = await readStore();
  return [
    ...new Set(
      Object.values(store.commands)
        .filter((command) => isUnsentPtiCommand(command.status))
        .map((command) => command.draftKey)
    ),
  ];
}

/** Every draft in the document, retired ones included — the reconcile has to
 *  see what it has already retired to stay idempotent. */
export async function listAllPtiDrafts(): Promise<PtiDraft[]> {
  await waitForStore();
  return Object.values((await readStore()).drafts);
}

export async function listAllPtiCommands(): Promise<PtiCommand[]> {
  await waitForStore();
  return Object.values((await readStore()).commands);
}

export async function nextPtiRetryAt(): Promise<string | null> {
  await waitForStore();
  const store = await readStore();
  return (
    Object.values(store.commands)
      .filter(
        (command) =>
          command.status === 'retryable' && command.nextAttemptAt !== null
      )
      .map((command) => command.nextAttemptAt as string)
      .sort()[0] ?? null
  );
}

export async function claimPtiCommand(commandId: string): Promise<PtiCommand | null> {
  return mutateStore((store) => {
    const entry = Object.entries(store.commands).find(
      ([, command]) => command.id === commandId
    );
    if (!entry) return null;
    const [identity, command] = entry;
    if (
      isTerminalPtiCommand(command.status) ||
      command.status === 'blocked' ||
      command.status === 'syncing'
    ) {
      return null;
    }
    const next: PtiCommand = {
      ...command,
      status: 'syncing',
      attempts: command.attempts + 1,
      nextAttemptAt: null,
      errorCode: null,
      error: null,
      updatedAt: new Date().toISOString(),
    };
    store.commands[identity] = next;
    return next;
  });
}

export async function completePtiCommand(
  commandId: string,
  result: { resultId?: string | null; inspectionId?: string } = {}
): Promise<PtiDraft | null> {
  return mutateStore((store) => completePtiCommandInStore(store, commandId, result));
}

export async function deferPtiCommand(
  commandId: string,
  failure: {
    status: 'queued' | 'retryable' | 'blocked';
    errorCode: string;
    error: string;
    nextAttemptAt?: string | null;
    /** The session that took the 401, so the auth sweep can tell a genuinely
     *  new sign-in from a re-queue under the key that just refused. Ignored
     *  for any errorCode other than `authentication_required`. */
    blockedAuthenticationKey?: string | null;
  }
): Promise<PtiDraft | null> {
  return mutateStore((store) => {
    const entry = Object.entries(store.commands).find(
      ([, command]) => command.id === commandId
    );
    if (!entry) return null;
    const [identity, command] = entry;
    const next: PtiCommand = {
      ...command,
      status: failure.status,
      nextAttemptAt: failure.nextAttemptAt ?? null,
      errorCode: failure.errorCode,
      error: failure.error,
      blockedAuthenticationKey:
        failure.errorCode === 'authentication_required'
          ? (failure.blockedAuthenticationKey ?? null)
          : null,
      // Stamped from the scope this document is already keyed by, never
      // plumbed down from the pass — the owner of a row cannot disagree with
      // the document it is written into (`inspection/command-repository.ts`).
      blockedUserId:
        failure.errorCode === 'authentication_required'
          ? (currentActorScope()?.userId ?? null)
          : null,
      updatedAt: new Date().toISOString(),
    };
    store.commands[identity] = next;
    const draft = store.drafts[next.draftKey];
    if (!draft) return null;
    if (next.kind === 'upload-photo' && next.entityId) {
      const itemStatus = next.status === 'blocked' ? 'blocked' : 'failed';
      draft.photos = draft.photos.map((photo) =>
        photo.id === next.entityId
          ? { ...photo, status: itemStatus, attempts: next.attempts, error: next.error }
          : photo
      );
    }
    draft.updatedAt = next.updatedAt;
    return draft;
  });
}
