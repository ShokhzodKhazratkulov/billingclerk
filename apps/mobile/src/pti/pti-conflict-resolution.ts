import { draftKey, isTerminalPtiCommand, mutateStore, ptiCommandIdentity } from './pti-store';

/** Explicit decision for a definitive duplicate refusal, never an ambiguous send. */
export async function resolvePtiOccurrenceConflict(key: string, clientMutationId: string): Promise<string> {
  return mutateStore((store) => {
    const draft = store.drafts[key] ?? store.drafts[`${key}:${clientMutationId}`];
    if (!draft || draft.clientMutationId !== clientMutationId) throw new Error('This saved report changed. Reopen Inspection history.');
    const retainedKey = `${draftKey(draft.type)}:${clientMutationId}`;
    if (draft.occurrenceConflictResolvedAt) return draft.key;
    const commands = Object.values(store.commands).filter((command) => command.draftKey === draft.key);
    const submit = commands.find((command) => command.kind === 'submit-inspection');
    if (!draft.completedAt || draft.inspectionId || submit?.status !== 'blocked' || submit.errorCode !== 'occurrence_completed') {
      throw new Error('Only a report refused because this inspection period is already complete can stop retrying here.');
    }
    if (commands.some((command) => command.status === 'syncing')) throw new Error('This report is sending. Wait for sending to finish.');
    if (store.drafts[retainedKey] && store.drafts[retainedKey] !== draft) throw new Error('A retained report already uses this identity. Reopen Inspection history.');
    const now = new Date().toISOString();
    delete store.drafts[draft.key];
    store.drafts[retainedKey] = { ...draft, key: retainedKey, retiredAt: now, occurrenceConflictResolvedAt: now, updatedAt: now };
    for (const command of commands) {
      delete store.commands[ptiCommandIdentity(command)];
      const retained = { ...command, draftKey: retainedKey, ...(!isTerminalPtiCommand(command.status) ? { status: 'cancelled' as const, completedAt: now, nextAttemptAt: null, updatedAt: now } : {}) };
      store.commands[ptiCommandIdentity(retained)] = retained;
    }
    return retainedKey;
  });
}
