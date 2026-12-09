import { currentActorScope, requireActorScope, sameActor } from '@/lib/actor-scope';
import {
  draftKey, ensureCommand, mutateStore, ptiCommandIdentity, readStore,
  type PtiStore,
} from './pti-store';
import type { PtiType } from './pti-domain';
import { authorizePtiReopen } from './pti-reopen-transport';
import { acknowledgePtiDraftInStore, completePtiCommandInStore } from './pti-command-completion';

export function isPtiPhotoRepairReason(reason: string | null): boolean {
  return reason !== null && ['photo_required', 'invalid_photos', 'request_too_large',
    'photo_preparation_required', 'submission_superseded', 'http_413'].includes(reason);
}

function repairSnapshot(store: PtiStore, type: PtiType) {
  const draft = store.drafts[draftKey(type)];
  if (!draft || !draft.completedAt || draft.inspectionId || draft.retiredAt) return null;
  const commands = Object.values(store.commands).filter((command) => command.draftKey === draft.key);
  const submit = commands.find((command) => command.kind === 'submit-inspection');
  if (submit?.status !== 'blocked' || !isPtiPhotoRepairReason(submit.errorCode) ||
      commands.some((command) => command.status === 'syncing' || command.status === 'done')) return null;
  return { draft, commands, submit, version: JSON.stringify({ draft, commands }) };
}

/** A receipt preserves an accepted attestation; a durable server fence authorizes
 * a replacement ID. Re-check actor and the complete local snapshot after I/O. */
export async function reopenPtiForMissingPhotos(type: PtiType): Promise<'reopened' | 'acknowledged' | false> {
  const actor = requireActorScope('Saved inspections');
  const before = repairSnapshot(await readStore(), type);
  if (!before || !sameActor(actor, currentActorScope())) return false;
  const response = await authorizePtiReopen(before.draft.clientMutationId);
  if (!sameActor(actor, currentActorScope())) return false;
  return mutateStore((store) => {
    if (!sameActor(actor, currentActorScope())) throw new Error('The signed-in workspace changed. Reopen PTI in the correct workspace.');
    const current = repairSnapshot(store, type);
    if (!current || current.version !== before.version) return false;
    const { draft, submit, commands } = current;
    if (response.inspection) {
      completePtiCommandInStore(store, submit.id, { inspectionId: response.inspection.id });
      const receipts = new Map(response.photos.map((photo) => [photo.clientMutationId, photo.id]));
      for (const command of commands) {
        const photoId = receipts.get(command.requestId);
        if (command.kind === 'upload-photo' && photoId) completePtiCommandInStore(store, command.id, { resultId: photoId });
      }
      acknowledgePtiDraftInStore(store, draft, new Date().toISOString());
      return 'acknowledged';
    }
    if (!response.replacementClientMutationId || response.replacementClientMutationId === draft.clientMutationId) {
      throw new Error('The server did not authorize a new inspection attempt. Try again.');
    }
    // Keep original files, including the previous signature. The server-issued
    // ID identifies the new attestation; an old request can no longer commit.
    draft.clientMutationId = response.replacementClientMutationId;
    if (submit.errorCode !== 'photo_required') {
      draft.photos = draft.photos.map((photo) => ({ ...photo, status: 'failed', error: 'This photo needs to be prepared again.' }));
    }
    draft.signatureUri = null;
    draft.completedAt = null;
    draft.updatedAt = new Date().toISOString();
    for (const command of commands) delete store.commands[ptiCommandIdentity(command)];
    for (const photo of draft.photos) ensureCommand(store, draft, 'upload-photo', photo.id, draft.clientMutationId);
    return 'reopened';
  });
}
