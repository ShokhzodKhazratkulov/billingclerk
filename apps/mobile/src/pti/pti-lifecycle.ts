import { acknowledgePtiDraftInStore } from './pti-command-completion';
/**
 * The PTI draft LIFECYCLE — retire, cancel, re-arm, discard, and the 401 sweep.
 *
 * Split out of `pti-repository.ts` at this repository's 600-line ceiling, and
 * the seam is a real one: that file is the driver's editing surface (start a
 * draft, answer an item, stage a signature, queue the submission) while this
 * one is everything that decides a draft is FINISHED — by acknowledgement, by
 * refusal, or by the shift day it belongs to closing. Those are the writes the
 * C-72 defect was missing entirely, so they are worth being able to read in one
 * place.
 *
 * Every function here runs inside `mutateStore`, so a retirement and the
 * cancellation it implies are serialized against a concurrent claim or settle
 * from the sync loop.
 */
import { Directory, File, Paths } from 'expo-file-system';
import { shouldResumeBlockedRow } from '@/inspection/auth-resume';
import { currentActorScope } from '@/lib/actor-scope';
import type { PtiType } from './pti-domain';
import { ptiDraftHoldsWork } from './pti-draft-lifetime';
import {
  draftKey,
  isTerminalPtiCommand,
  mutateStore,
  ptiCommandIdentity,
  type PtiCommand,
  type PtiDraft,
  type PtiStore,
} from './pti-store';

export function evidenceDirectory(draft: PtiDraft): Directory {
  return draft.evidenceDirectoryKey
    ? new Directory(Paths.document, 'pti-evidence-v2', draft.type, draft.evidenceDirectoryKey)
    : new Directory(Paths.document, 'pti-evidence', draft.type);
}

function commandsForDraft(store: PtiStore, key: string): PtiCommand[] {
  return Object.values(store.commands).filter(
    (command) => command.draftKey === key
  );
}

/** Deletes a draft, every command addressed to it, and its evidence files.
 *  The one place in this module that removes durable driver work — every
 *  caller has to have established that nothing is left to send. */
export function deleteDraftInStore(store: PtiStore, key: string): boolean {
  const draft = store.drafts[key];
  if (!draft) return false;
  const directory = evidenceDirectory(draft);
  if (directory.exists) directory.delete();
  delete store.drafts[key];
  for (const command of commandsForDraft(store, key)) {
    delete store.commands[ptiCommandIdentity(command)];
  }
  return true;
}

/**
 * Garbage-collects a draft once nothing about it is left to send: every
 * command has reached a terminal status (`done`, or `cancelled` for a draft
 * whose submit can never be accepted). Mirrors `inspection/repository.ts`'s
 * `discardSessionFiles`.
 *
 * WHO ACTUALLY CALLS IT, stated exactly — the docstring this replaces named a
 * caller that did not exist, which is how the only garbage collector in the
 * feature ended up reachable from one button behind an `acknowledged` guard:
 *
 *  - the success screen's Done, once the driver has read the acknowledgement;
 *  - `reconcilePtiAgainstToday`, which sweeps every retired-and-terminal draft
 *    on launch (`pti-recovery.ts`);
 *  - `startDraft`, implicitly, when the next inspection of the same type
 *    replaces a retired one.
 *
 * NOT the sync loop. `runPtiSync` retires and stops there on purpose: the
 * driver may be standing on the success screen reading the equipment label,
 * the defect count and "Server confirmed." — all of which live on this draft —
 * and collecting it there would blank the screen mid-read.
 *
 * A driver can never lose an in-progress draft: `completedAt === null` returns
 * false before anything is touched.
 */
export async function discardDraftIfFullySynced(type: PtiType): Promise<boolean> {
  return discardDraftKeyIfFullySynced(draftKey(type));
}

/** `discardDraftIfFullySynced` addressed by draft key — what the sync loop and
 *  the reconcile hold, neither of which has a `PtiType` in hand. */
export async function discardDraftKeyIfFullySynced(key: string): Promise<boolean> {
  return mutateStore((store) => {
    const draft = store.drafts[key];
    if (!draft || draft.completedAt === null || draft.occurrenceConflictResolvedAt) return false;
    const commands = commandsForDraft(store, key);
    const submit = commands.find((command) => command.kind === 'submit-inspection');
    if (!submit) return false;
    // A cancelled submit only counts for a RETIRED draft. Cancellation is a
    // decision the reconcile makes against server truth; reading it as
    // "discardable" on a live draft would let a stray write delete signed work.
    if (submit.status !== 'done' && !(draft.retiredAt !== null && submit.status === 'cancelled')) {
      return false;
    }
    if (!commands.every((command) => isTerminalPtiCommand(command.status))) return false;
    return deleteDraftInStore(store, key);
  });
}

/** Why a draft stopped being the driver's live inspection. Recorded for the
 *  report the coordinator reads, not shown to a driver. */
export type PtiRetireReason =
  | 'submit-acknowledged'
  | 'shift-window-closed'
  | 'server-already-has-row';

/**
 * Retires a draft — the release described on `PtiDraft.retiredAt`.
 *
 * `cancelCommands` is the difference between "the server took it" and "the
 * server can never take it". Acknowledged submits leave their `upload-photo`
 * commands alone so the photos still drain onto the accepted inspection; a
 * draft whose shift day has aged out, or whose row the server already holds,
 * cancels everything still unsent, because sending it would be refused
 * forever and counting it wedges sign-out.
 *
 * `unfiled` is a THIRD fact on top of that, and it decides whether the row may
 * ever be collected without the driver saying so. See `PtiDraft.unfiledAt`.
 */
export async function retirePtiDraft(
  draftKeyValue: string,
  options: { cancelCommands: boolean; reason: PtiRetireReason; unfiled?: boolean }
): Promise<boolean> {
  return mutateStore((store) => {
    const draft = store.drafts[draftKeyValue];
    if (!draft || draft.retiredAt !== null) return false;
    const now = new Date().toISOString();
    draft.retiredAt = now;
    // Stamped here and nowhere else. See `PtiDraft.unfiledAt`: it is what stops
    // the launch sweep from collecting a signed DVIR the server never received.
    if (options.unfiled === true) draft.unfiledAt = now;
    draft.updatedAt = now;
    // THE ONE FACT THAT OUTLIVES THIS DRAFT (D-2026-0909-10). Written only for
    // a genuine server acknowledgement — never for the other two retirement
    // reasons, which are refusals or "the server already had it" — so the
    // success screen can still say "Logged on the server" after the draft
    // itself is long gone (Done, the launch sweep, or the next inspection
    // replacing it all delete the row; nothing deletes this).
    if (options.reason === 'submit-acknowledged') {
      acknowledgePtiDraftInStore(store, draft, now);
    }
    if (options.cancelCommands) {
      for (const command of commandsForDraft(store, draftKeyValue)) {
        if (isTerminalPtiCommand(command.status)) continue;
        store.commands[ptiCommandIdentity(command)] = {
          ...command,
          status: 'cancelled',
          nextAttemptAt: null,
          updatedAt: now,
          completedAt: now,
        };
      }
    }
    return true;
  });
}

/**
 * Puts a refused submit back in the queue, ONCE, because the server proved it
 * has no row for this shift.
 *
 * Safe to re-send: `POST /api/mobile/v1/pti` is idempotent on
 * `clientMutationId` (`findPtiReplay`), so the worst case of a re-arm that was
 * wrong is the replay response, not a duplicate DVIR record.
 */
export async function rearmPtiSubmit(commandId: string): Promise<boolean> {
  return mutateStore((store) => {
    const entry = Object.entries(store.commands).find(
      ([, command]) => command.id === commandId
    );
    if (!entry) return false;
    const [identity, command] = entry;
    if (command.status !== 'blocked' && command.status !== 'retryable') return false;
    store.commands[identity] = {
      ...command,
      status: 'queued',
      nextAttemptAt: null,
      errorCode: null,
      error: null,
      blockedAuthenticationKey: null,
      blockedUserId: null,
      updatedAt: new Date().toISOString(),
    };
    return true;
  });
}

/**
 * The escape hatch behind "Discard and start over".
 *
 * REFUSES when the server already holds this shift's row: deleting then would
 * throw away the only local copy of a record the driver can no longer see, and
 * a second inspection would be minted under a fresh `clientMutationId`. That
 * case retires instead — same release for the driver, no destroyed evidence.
 */
export async function discardRefusedDraft(
  type: PtiType,
  options: { serverHasRowForShift: boolean }
): Promise<'discarded' | 'retired' | 'absent'> {
  if (options.serverHasRowForShift) {
    const retired = await retirePtiDraft(draftKey(type), {
      cancelCommands: true,
      reason: 'server-already-has-row',
    });
    if (!retired) return 'absent';
    await discardDraftIfFullySynced(type);
    return 'retired';
  }
  return mutateStore((store) =>
    deleteDraftInStore(store, draftKey(type)) ? 'discarded' : 'absent'
  );
}

/**
 * Removes an UNSIGNED, EMPTY draft whose shift day has passed — the phantom
 * `judgePtiDraftShiftDay` (`pti-draft-lifetime.ts`) calls `abandoned`, judged
 * against a LIVE server answer (D-2026-0910-1: resumed the next morning, such
 * a draft filed a pre-trip under the previous day).
 *
 * Three refusals, all under the store lock. The identity the caller judged is
 * checked, so a draft minted or answered between the decision and this write
 * is never the one deleted. A signed draft is never touched: `completedAt`
 * set means a queued DVIR, and those are the reconcile's to retire. And a
 * draft that HOLDS WORK is refused outright even if the caller judged it
 * empty — the emptiness is re-read here, not trusted (adversarial review,
 * D-2026-0910-3): answers, photos and a staged signature are evidence only the
 * driver may discard, through `startOverStalePtiDraft`.
 *
 * Not silent, for the same reason the unfiled replacement in `startDraft` is
 * not: the office should be able to see, in the device log, that a draft from
 * a previous day was set aside.
 */
export async function discardAbandonedPtiDraft(
  key: string,
  judged: { shiftDate: string | null; startedAt: string; updatedAt: string }
): Promise<boolean> {
  return mutateStore((store) => {
    const draft = store.drafts[key];
    if (!draft || draft.completedAt !== null || draft.retiredAt !== null) return false;
    if (
      draft.shiftDate !== judged.shiftDate ||
      draft.startedAt !== judged.startedAt ||
      draft.updatedAt !== judged.updatedAt
    ) {
      return false;
    }
    if (ptiDraftHoldsWork(draft)) return false;
    console.warn('[pti-lifecycle] discarding an abandoned unsigned PTI draft', {
      type: draft.type,
      shiftDate: draft.shiftDate,
      startedAt: draft.startedAt,
      updatedAt: draft.updatedAt,
    });
    return deleteDraftInStore(store, key);
  });
}

/**
 * The driver's "Start over" on a stale draft that holds work (verdict `stale`):
 * deletes the unsigned draft, its commands and its evidence. Driver-initiated
 * only — this is the one path that may remove answers, photos and a staged
 * signature, and it exists so that no automatic rule ever has to.
 */
export async function startOverStalePtiDraft(key: string, expectedClientMutationId?: string): Promise<boolean> {
  return mutateStore((store) => {
    const draft = store.drafts[key];
    if (!draft || draft.completedAt !== null || draft.retiredAt !== null) return false;
    if (expectedClientMutationId && draft.clientMutationId !== expectedClientMutationId) throw new Error('This unfinished inspection changed. Reopen Inspection history.');
    console.warn('[pti-lifecycle] driver started over a stale unsigned PTI draft', {
      type: draft.type,
      shiftDate: draft.shiftDate,
      startedAt: draft.startedAt,
      answers: Object.keys(draft.answers).length,
      photos: draft.photos.length,
    });
    return deleteDraftInStore(store, key);
  });
}

/**
 * The driver's "Continue as today's inspection" on a stale draft: re-dates an
 * unsigned draft to the server's current shift day and keeps every answer and
 * photo. Two things are cleared because they certified the OLD day: the staged
 * signature (drawn under an attestation that named that day — the driver signs
 * again on the review screen) and the 396.13 prior-report certification (the
 * "last report" may have changed since; the gate re-runs if the server still
 * requires it). `startedAt` is left as it was: it is when the walk began, and
 * the server clamps the duration it derives from it.
 */
export async function restampPtiDraftShiftDay(
  key: string,
  shift: { shiftDate: string; timeZone: string }
): Promise<PtiDraft | null> {
  let staleSignature: string | null = null;
  const next = await mutateStore((store): PtiDraft | null => {
    const draft = store.drafts[key];
    if (!draft || draft.completedAt !== null || draft.retiredAt !== null) return null;
    staleSignature = draft.signatureUri;
    const updated: PtiDraft = {
      ...draft,
      shiftDate: shift.shiftDate,
      timeZone: shift.timeZone,
      signatureUri: null,
      priorReview: null,
      updatedAt: new Date().toISOString(),
    };
    store.drafts[key] = updated;
    console.warn('[pti-lifecycle] driver re-dated a stale unsigned PTI draft', {
      type: draft.type,
      from: draft.shiftDate,
      to: shift.shiftDate,
      answers: Object.keys(draft.answers).length,
    });
    return updated;
  });
  // Only after the store commits, and best effort: an orphan PNG in the draft
  // directory is removed wholesale when the inspection retires.
  if (staleSignature) {
    try {
      const file = new File(staleSignature);
      if (file.exists) file.delete();
    } catch {
      // see above
    }
  }
  return next;
}

/**
 * PTI joins the 401 sweep.
 *
 * Until this landed PTI was the ONE durable queue `runOneShotRecoveries` never
 * touched: a submit that took a 401 while the driver's session was expiring
 * stayed `blocked` for the life of the install, even after they signed back in
 * on the same phone. Same row predicate as the inspection, driver and trip
 * outboxes — `shouldResumeBlockedRow`, imported rather than restated.
 */
export async function resumePtiAuthenticationCommands(
  authenticationKey: string
): Promise<number> {
  return mutateStore((store) => {
    const userId = currentActorScope()?.userId ?? null;
    let resumed = 0;
    for (const [identity, command] of Object.entries(store.commands)) {
      if (!shouldResumeBlockedRow(command, authenticationKey, userId)) continue;
      store.commands[identity] = {
        ...command,
        status: 'queued',
        nextAttemptAt: null,
        errorCode: null,
        error: null,
        blockedAuthenticationKey: null,
        blockedUserId: null,
        updatedAt: new Date().toISOString(),
      };
      resumed += 1;
    }
    return resumed;
  });
}
