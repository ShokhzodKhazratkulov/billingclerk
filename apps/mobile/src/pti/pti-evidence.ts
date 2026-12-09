import { PTI_PHOTO_CAP } from '@billingclerk/shared/pti-evidence-limits';
/**
 * The PTI writers that put a FILE beside the draft — a photo or the driver's
 * signature — split out of `pti-repository.ts` at this repository's 600-line
 * ceiling. Same store, same lock (`mutateStore`), same one rule as every other
 * writer: a draft the store no longer holds is never re-created from the
 * caller's copy (C-86), and the durable copy made for it is unlinked again.
 *
 * `pti-repository.ts` re-exports all three, so it stays the ONE import site.
 */
import { File } from 'expo-file-system';
import { evidenceDirectory } from './pti-lifecycle';
import {
  ensureCommand,
  mutateStore,
  ptiLocalId,
  ptiCommandIdentity,
  type PtiDraft,
  type PtiQueuedPhoto,
} from './pti-store';

async function durableCopy(
  sourceUri: string,
  draft: PtiDraft,
  name: string
): Promise<File> {
  const directory = evidenceDirectory(draft);
  directory.create({ idempotent: true, intermediates: true });
  const destination = new File(directory, name);
  await new File(sourceUri).copy(destination, { overwrite: true });
  return destination;
}

/** A type key is reusable; the request identity is the evidence owner. */
function assertEvidenceDraftIsCurrent(current: PtiDraft, expected: PtiDraft): void {
  if (current.clientMutationId !== expected.clientMutationId || current.retiredAt !== null) {
    throw new Error('This inspection changed while its evidence was being prepared. Open its current inspection from Today.');
  }
  if (current.completedAt !== null || current.inspectionId !== null) {
    throw new Error('This inspection is already signed. Reopen it before changing evidence.');
  }
}

/** Copy first, then verify the owning request is still editable under the store lock. */
export async function stagePtiSignature(
  draft: PtiDraft,
  sourceUri: string
): Promise<PtiDraft> {
  const destination = await durableCopy(sourceUri, draft, `signature-${ptiLocalId()}.png`);
  let superseded: string | null = null;
  try {
    const next = await mutateStore((store): PtiDraft | null => {
      // A draft the store no longer holds is never re-created from the
      // caller's copy (C-86): a signature staged onto a deleted draft would
      // certify a shift day nothing else remembers.
      const current = store.drafts[draft.key];
      if (!current) return null;
      assertEvidenceDraftIsCurrent(current, draft);
      // Re-signing writes a NEW file (the name carries a fresh local id), so
      // the previous one is now unreferenced. Captured here, inside the store
      // mutation, rather than read from the caller's `draft`: that argument may
      // be a stale copy from before an earlier re-sign, and deleting by it
      // would unlink a file the store still points at.
      superseded =
        current.signatureUri && current.signatureUri !== destination.uri
          ? current.signatureUri
          : null;
      const updated: PtiDraft = {
        ...current,
        signatureUri: destination.uri,
        clientSignedAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      store.drafts[draft.key] = updated;
      return updated;
    });
    if (next === null) {
      if (destination.exists) destination.delete();
      return draft;
    }
    // Only after the store commits: a delete before it would destroy the only
    // signature this phone holds if the write then failed. Best effort — a
    // file that is already gone must not fail a signature that IS saved.
    if (superseded) {
      try {
        const stale = new File(superseded);
        if (stale.exists) stale.delete();
      } catch {
        // Leaves an orphan PNG in the draft directory; the draft's own cleanup
        // removes the directory wholesale when the inspection retires.
      }
    }
    return next;
  } catch (cause) {
    if (destination.exists) destination.delete();
    throw cause;
  }
}

export async function enqueuePtiPhoto(
  draft: PtiDraft,
  sectionKey: string,
  itemKey: string,
  sourceUri: string
): Promise<PtiDraft> {
  const id = ptiLocalId();
  const destination = await durableCopy(sourceUri, draft, `${id}.jpg`);
  try {
    const next = await mutateStore((store): PtiDraft | null => {
      const current = store.drafts[draft.key];
      if (!current) return null;
      assertEvidenceDraftIsCurrent(current, draft);
      if (current.photos.length >= PTI_PHOTO_CAP) throw new Error(`This inspection already has ${PTI_PHOTO_CAP} photos. Remove an extra photo before adding another.`);
      const photo: PtiQueuedPhoto = {
        id,
        sectionKey,
        itemKey,
        localUri: destination.uri,
        status: 'queued',
        attempts: 0,
        remoteId: null,
        error: null,
      };
      const next: PtiDraft = {
        ...current,
        photos: [...current.photos, photo],
        updatedAt: new Date().toISOString(),
      };
      store.drafts[draft.key] = next;
      ensureCommand(store, next, 'upload-photo', id, next.clientMutationId);
      return next;
    });
    if (next === null) {
      if (destination.exists) destination.delete();
      return draft;
    }
    return next;
  } catch (cause) {
    if (destination.exists) destination.delete();
    throw cause;
  }
}

export async function removePtiPhoto(draft: PtiDraft, id: string): Promise<PtiDraft> {
  let removedUri: string | null = null;
  const updated = await mutateStore((store) => {
    const current = store.drafts[draft.key];
    if (!current) throw new Error('This inspection is no longer on this phone.');
    assertEvidenceDraftIsCurrent(current, draft);
    const target = current.photos.find((photo) => photo.id === id);
    if (!target) return current;
    removedUri = target.localUri;
    const next: PtiDraft = { ...current, photos: current.photos.filter((photo) => photo.id !== id), updatedAt: new Date().toISOString() };
    store.drafts[draft.key] = next;
    for (const command of Object.values(store.commands)) {
      if (command.draftKey === draft.key && command.kind === 'upload-photo' && command.entityId === id) {
        delete store.commands[ptiCommandIdentity(command)];
      }
    }
    return next;
  });
  // Persist removal before unlinking the file; a failed store write must keep
  // the driver's only copy. An orphan is collected with the draft directory.
  if (removedUri) {
    try { const file = new File(removedUri); if (file.exists) file.delete(); }
    catch { console.warn('[pti-evidence] Removed photo file will be cleaned with the inspection.'); }
  }
  return updated;
}

/** Replace bytes only on an unsigned draft, after a successful sibling copy.
 * The original remains until the inspection is acknowledged or discarded. */
export async function replacePtiPhoto(draft: PtiDraft, id: string, originalUri: string, sourceUri: string): Promise<PtiDraft> {
  const destination = await durableCopy(sourceUri, draft, `${id}-repair-${ptiLocalId()}.jpg`);
  try {
    return await mutateStore((store) => {
      const current = store.drafts[draft.key];
      if (current) assertEvidenceDraftIsCurrent(current, draft);
      const photo = current?.photos.find((item) => item.id === id);
      if (!current || current.completedAt || !photo || photo.localUri !== originalUri) {
        throw new Error('This photo changed while it was being prepared. Try again.');
      }
      const next = { ...current, photos: current.photos.map((item) => item.id === id ?
        { ...item, localUri: destination.uri, status: 'queued' as const, error: null } : item), updatedAt: new Date().toISOString() };
      store.drafts[draft.key] = next;
      return next;
    });
  } catch (cause) { if (destination.exists) destination.delete(); throw cause; }
}
