/**
 * Projecting a command's status back onto the session row it describes.
 *
 * Split out of `store.ts` at this repository's 600-line ceiling. A SPLIT, not a
 * bump, and the seam is real: everything left in `store.ts` is storage — the
 * key, the migration, the serialized write queue — while this is a pure
 * function over a session document that never touches `expo-sqlite`. `store.ts`
 * re-exports it, so every existing `from './store'` import keeps working.
 */
import type {
  DurableInspectionSession,
  OfflineCommand,
  QueueStatus,
} from './store-types';

export function updateCommandItem(
  session: DurableInspectionSession,
  command: OfflineCommand
): void {
  // An exhaustive switch, deliberately, rather than a ternary chain ending in a
  // bare `: 'queued'`. That fallthrough silently labelled any status it did not
  // know as "queued" — the one word that tells a driver there is nothing to do.
  // Written this way, the NEXT status added here is a compile error.
  const itemStatus: QueueStatus = (() => {
    switch (command.status) {
      case 'done':
        return 'done';
      case 'syncing':
        return 'syncing';
      case 'blocked':
        return 'blocked';
      case 'retryable':
      case 'needs_attention':
        return 'failed';
      case 'queued':
        return 'queued';
    }
  })();
  if (command.kind === 'upload-evidence' && command.entityId) {
    session.evidence = session.evidence.map((item) =>
      item.id === command.entityId
        ? {
            ...item,
            status: itemStatus,
            attempts: command.attempts,
            remoteId: command.resultId ?? item.remoteId,
            error: command.error,
          }
        : item
    );
  }
  // `delete-damage` is deliberately NOT projected onto its mark: the row it
  // targets is a tombstone whose status/attempts still describe the UPLOAD that
  // has to settle first. Overwriting them would erase the only record of
  // whether that upload ever reached the server.
  if (command.kind === 'upload-damage' && command.entityId) {
    session.damages = session.damages.map((item) =>
      item.id === command.entityId
        ? {
            ...item,
            status: itemStatus,
            attempts: command.attempts,
            remoteId: command.resultId ?? item.remoteId,
            error: command.error,
          }
        : item
    );
  }
}
