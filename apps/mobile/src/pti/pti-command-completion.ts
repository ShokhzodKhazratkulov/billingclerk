import type { PtiCommand, PtiDraft, PtiStore } from './pti-store';

export function completePtiCommandInStore(
  store: PtiStore, commandId: string,
  result: { resultId?: string | null; inspectionId?: string } = {}
): PtiDraft | null {
  const entry = Object.entries(store.commands).find(
    ([, command]) => command.id === commandId
  );
  if (!entry) return null;
  const [identity, command] = entry;
  const now = new Date().toISOString();
  const next: PtiCommand = {
    ...command,
    status: 'done',
    resultId: result.resultId ?? command.resultId,
    nextAttemptAt: null,
    errorCode: null,
    error: null,
    updatedAt: now,
    completedAt: now,
  };
  store.commands[identity] = next;
  const draft = store.drafts[next.draftKey];
  if (!draft) return null;
  if (next.kind === 'submit-inspection' && result.inspectionId) {
    draft.inspectionId = result.inspectionId;
  }
  if (next.kind === 'upload-photo' && next.entityId) {
    draft.photos = draft.photos.map((photo) =>
      photo.id === next.entityId
        ? { ...photo, status: 'done', remoteId: next.resultId ?? photo.remoteId, error: null }
        : photo
    );
  }
  draft.updatedAt = now;
  return draft;
}

export function acknowledgePtiDraftInStore(store: PtiStore, draft: PtiDraft, now: string): void {
  draft.retiredAt = now;
  draft.updatedAt = now;
  store.lastAcknowledged[draft.type] = { acknowledgedAt: now };
}
