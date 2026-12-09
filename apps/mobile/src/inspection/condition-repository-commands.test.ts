/**
 * Command-lifecycle half of the condition-mark suite.
 *
 * Split out of condition-repository.test.ts, which crossed the 600-line ceiling.
 * Same module under test; this file owns what the OUTBOX does with a mark —
 * store ownership over a stale screen snapshot, tombstone hygiene, and what
 * `blocked` does and does not prove. The mark lifecycle itself stays next door.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { INSPECTION_PHOTO_CAP } from '@billingclerk/shared/inspection-shared';
import {
  ConditionMarkRejectedError,
  claimCommand,
  completeCommand,
  enqueueConditionMark,
  enqueuePhoto,
  listSessionCommands,
  loadSession,
  queueInspectionFinish,
  recoverInterruptedCommands,
  removeConditionMark,
  replaceConditionMark,
  saveSession,
  type DurableInspectionSession,
} from './repository';
import { mutateStore } from './store';
import { actorScopedKey, bindActorScope } from '@/lib/actor-scope';

// The durable stores are per-actor (src/lib/actor-scope.ts). A suite that
// touches one has to say which signed-in actor it runs as, and address the
// document by the SCOPED key the store actually writes.
const ACTOR_UNDER_TEST = { userId: 'user-under-test', orgId: 'org-under-test' };
bindActorScope(ACTOR_UNDER_TEST);
const OFFLINE_STORE_KEY = actorScopedKey('billingclerk.offline.store.v2', ACTOR_UNDER_TEST);

const nativeState = vi.hoisted(() => ({
  values: {} as Record<string, string>,
  fileSeq: 0,
}));
const runtimeModes = vi.hoisted(() => ({
  cameraPreview: false,
  demoMode: false,
  phase5Qa: false,
}));

vi.mock('expo-sqlite/kv-store', () => ({
  default: {
    getItem: vi.fn(async (key: string) => nativeState.values[key] ?? null),
    setItem: vi.fn(async (key: string, value: string) => {
      nativeState.values[key] = value;
    }),
    removeItem: vi.fn(async (key: string) => {
      delete nativeState.values[key];
    }),
  },
}));
vi.mock('@/lib/runtime-modes', () => ({ mobileRuntimeModes: runtimeModes }));

vi.mock('expo-file-system', () => {
  class Directory {
    uri: string;
    exists = true;
    constructor(...parts: (string | { uri: string })[]) {
      const [base, ...children] = parts.map((part) =>
        typeof part === 'string' ? part : part.uri
      );
      this.uri = children.length ? `${base?.replace(/\/$/, '')}/${children.join('/')}` : (base ?? '');
    }
    create() {}
    delete() {}
  }
  class File {
    uri: string;
    exists = true;
    size = 2048;
    md5: string;
    constructor(...parts: (string | { uri: string })[]) {
      const [base, ...children] = parts.map((part) =>
        typeof part === 'string' ? part : part.uri
      );
      this.uri = children.length ? `${base?.replace(/\/$/, '')}/${children.join('/')}` : (base ?? '');
      nativeState.fileSeq += 1;
      this.md5 = `digest-${nativeState.fileSeq}`;
    }
    async copy() {}
    delete() {
      this.exists = false;
    }
  }
  return { Directory, File, Paths: { document: { uri: 'document:///' } } };
});

async function commandsFor(session: DurableInspectionSession) {
  return listSessionCommands(session.key);
}

async function markCommand(session: DurableInspectionSession, entityId: string) {
  const commands = await commandsFor(session);
  return commands.find(
    (command) => command.kind === 'upload-damage' && command.entityId === entityId
  );
}


describe('condition marks — the store owns what the outbox writes', () => {
  beforeEach(() => {
    nativeState.values = {};
    nativeState.fileSeq = 0;
  });

  it('does not let a stale screen snapshot revert a remoteId a sync earned', async () => {
    // The screen holds the session in a ref. A background sync writes remoteIds
    // straight to the store and cannot tell that screen. Before this, the next
    // keystroke wrote the stale snapshot back and reverted them — cosmetic once,
    // but a remoteId is now what releases a queued condition mark, so the mark's
    // command became ineligible forever inside the uploadsDone barrier and the
    // vehicle could never be signed.
    const session = await loadSession('load-19', 'Pickup', 'vehicle-1');
    const withPhoto = await enqueuePhoto(session, 'file:///left.jpg', 'left');
    const photoId = withPhoto.evidence[0]!.id;
    await mutateStore((store) => {
      const stored = store.sessions[withPhoto.key];
      if (!stored) return;
      stored.evidence = stored.evidence.map((item) =>
        item.id === photoId
          ? { ...item, status: 'done' as const, remoteId: 'photo_server_1' }
          : item
      );
      stored.token = 'token-1';
    });

    // The screen writes back what IT last saw: no remoteId, no token.
    const saved = await saveSession({ ...withPhoto, comments: 'gate was locked' });

    expect(saved.comments).toBe('gate was locked');
    expect(saved.evidence[0]?.remoteId).toBe('photo_server_1');
    expect(saved.evidence[0]?.status).toBe('done');
    expect(saved.token).toBe('token-1');
  });

  it('refuses a photo at the cap instead of letting the server block the sign', async () => {
    // A breach is a 409, which classifies as blocked, which is terminal — and
    // every upload-evidence command sits inside the uploadsDone barrier, so one
    // over-cap close-up made the inspection permanently unsignable.
    const session = await loadSession('load-20', 'Pickup', 'vehicle-1');
    await mutateStore((store) => {
      store.sessions[session.key] = {
        ...session,
        evidence: Array.from({ length: INSPECTION_PHOTO_CAP }, (_, index) => ({
          id: `photo-${index}`,
          angle: null,
          localUri: `document:///photo-${index}.jpg`,
          status: 'done' as const,
          attempts: 1,
          remoteId: `photo_server_${index}`,
          error: null,
          digest: `digest-existing-${index}`,
          bytes: 2048,
          conditionMarkId: null,
        })),
      };
    });
    const full = await loadSession('load-20', 'Pickup', 'vehicle-1');
    await expect(
      enqueuePhoto(full, 'file:///one-too-many.jpg', null)
    ).rejects.toBeInstanceOf(ConditionMarkRejectedError);
    const after = await loadSession('load-20', 'Pickup', 'vehicle-1');
    expect(after.evidence).toHaveLength(INSPECTION_PHOTO_CAP);
  });

  it('unlinks an IN-FLIGHT close-up on replace rather than following the new mark', async () => {
    // The close-up's damageId was resolved from the pre-claim snapshot and is
    // already on the wire. upload-evidence is the only carrier of that link and
    // its command is not re-minted, so relinking locally would claim an
    // association the server will never hold.
    const session = await loadSession('load-21', 'Pickup', 'vehicle-1');
    const withMark = await enqueueConditionMark(
      await enqueuePhoto(session, 'file:///left.jpg', 'left'),
      { code: 'S' }
    );
    const markId = withMark.damages[0]!.id;
    const withCloseUp = await enqueuePhoto(withMark, 'file:///closeup.jpg', null, markId);
    const closeUpId = withCloseUp.evidence[1]!.id;
    const markUpload = await markCommand(withCloseUp, markId);
    await claimCommand(markUpload!.id);
    await completeCommand(markUpload!.id, { resultId: 'damage_server_1' });
    // The close-up is claimed and in flight.
    const closeUpCommand = (await commandsFor(withCloseUp)).find(
      (entry) => entry.kind === 'upload-evidence' && entry.entityId === closeUpId
    );
    await claimCommand(closeUpCommand!.id);

    const sent = await loadSession('load-21', 'Pickup', 'vehicle-1');
    const after = await replaceConditionMark(sent, markId, { code: 'D' });

    expect(after.evidence.find((item) => item.id === closeUpId)?.conditionMarkId).toBeNull();
  });
});

describe('condition marks — store hygiene', () => {
  beforeEach(() => {
    nativeState.values = {};
    nativeState.fileSeq = 0;
  });

  it('retires a tombstone once its delete has landed', async () => {
    const session = await loadSession('load-14', 'Pickup', 'vehicle-1');
    const withMark = await enqueueConditionMark(session, { code: 'S' });
    const id = withMark.damages[0]!.id;
    const upload = await markCommand(withMark, id);
    await claimCommand(upload!.id);
    await completeCommand(upload!.id, { resultId: 'damage_server_1' });
    const removed = await removeConditionMark(
      await loadSession('load-14', 'Pickup', 'vehicle-1'),
      id
    );
    const deleteCommand = (await commandsFor(removed)).find(
      (entry) => entry.kind === 'delete-damage'
    );
    await claimCommand(deleteCommand!.id);
    await completeCommand(deleteCommand!.id, {});

    await recoverInterruptedCommands();
    const settled = await loadSession('load-14', 'Pickup', 'vehicle-1');
    expect(settled.damages).toHaveLength(0);
    expect(
      (await commandsFor(settled)).filter((entry) => entry.entityId === id)
    ).toHaveLength(0);
  });

  it('retires a tombstone whose upload proved the row never reached the server', async () => {
    // A blocked upload never committed anything, so its delete would wait on a
    // remoteId that can never arrive. Nothing else clears that.
    const session = await loadSession('load-15', 'Pickup', 'vehicle-1');
    const withMark = await enqueueConditionMark(session, { code: 'S' });
    const id = withMark.damages[0]!.id;
    const upload = await markCommand(withMark, id);
    await claimCommand(upload!.id);
    const store = JSON.parse(nativeState.values[OFFLINE_STORE_KEY]!) as {
      commands: Record<string, { kind: string; entityId: string | null; status: string }>;
    };
    for (const command of Object.values(store.commands)) {
      if (command.kind === 'upload-damage' && command.entityId === id) {
        command.status = 'blocked';
      }
    }
    nativeState.values[OFFLINE_STORE_KEY] = JSON.stringify(store);

    const removed = await removeConditionMark(
      await loadSession('load-15', 'Pickup', 'vehicle-1'),
      id
    );
    expect(removed.damages[0]?.removedAt).toBeTruthy();

    await recoverInterruptedCommands();
    const settled = await loadSession('load-15', 'Pickup', 'vehicle-1');
    expect(settled.damages).toHaveLength(0);
    expect(await commandsFor(settled)).toHaveLength(0);
  });
});

describe('settleRemovedMarks — what "blocked" does and does not prove', () => {
  beforeEach(() => {
    nativeState.values = {};
    nativeState.fileSeq = 0;
  });

  async function blockUpload(
    key: string,
    entityId: string,
    patch: { attempts: number; errorCode: string }
  ) {
    await mutateStore((store) => {
      for (const command of Object.values(store.commands)) {
        if (
          command.sessionKey === key &&
          command.kind === 'upload-damage' &&
          command.entityId === entityId
        ) {
          command.status = 'blocked';
          command.attempts = patch.attempts;
          command.errorCode = patch.errorCode;
        }
      }
    });
  }

  it('keeps a tombstone whose upload blocked on its SECOND attempt', async () => {
    // Attempt 1 can commit and lose its response; attempt 2 then takes the 4xx
    // that blocks. Retiring there deletes the only local trace of a mark the
    // server still holds, and it prints on the signed BOL with nothing left
    // that could delete it.
    const session = await loadSession('load-22', 'Pickup', 'vehicle-1');
    const withMark = await enqueueConditionMark(session, { code: 'S' });
    const id = withMark.damages[0]!.id;
    await blockUpload(withMark.key, id, { attempts: 2, errorCode: 'http_409' });
    const removed = await removeConditionMark(
      await loadSession('load-22', 'Pickup', 'vehicle-1'),
      id
    );
    expect(removed.damages[0]?.removedAt).toBeTruthy();

    await recoverInterruptedCommands();
    const settled = await loadSession('load-22', 'Pickup', 'vehicle-1');
    expect(settled.damages).toHaveLength(1);
  });

  it('keeps a tombstone blocked on authentication, which re-login resumes', async () => {
    const session = await loadSession('load-23', 'Pickup', 'vehicle-1');
    const withMark = await enqueueConditionMark(session, { code: 'S' });
    const id = withMark.damages[0]!.id;
    await blockUpload(withMark.key, id, {
      attempts: 1,
      errorCode: 'authentication_required',
    });
    await removeConditionMark(await loadSession('load-23', 'Pickup', 'vehicle-1'), id);

    await recoverInterruptedCommands();
    const settled = await loadSession('load-23', 'Pickup', 'vehicle-1');
    expect(settled.damages).toHaveLength(1);
  });

  it('retires a tombstone whose FIRST attempt got a definitive refusal', async () => {
    const session = await loadSession('load-24', 'Pickup', 'vehicle-1');
    const withMark = await enqueueConditionMark(session, { code: 'S' });
    const id = withMark.damages[0]!.id;
    await blockUpload(withMark.key, id, { attempts: 1, errorCode: 'http_422' });
    await removeConditionMark(await loadSession('load-24', 'Pickup', 'vehicle-1'), id);

    await recoverInterruptedCommands();
    const settled = await loadSession('load-24', 'Pickup', 'vehicle-1');
    expect(settled.damages).toHaveLength(0);
  });
});

/**
 * The removal a SIGNATURE already carried out (defect F6, class C-42).
 *
 * Once `sign-inspection` is `done`, every mark the device declared is gone from
 * the database — the server applies the declaration inside the signing
 * transaction — so the delete that lost the race is now certain to succeed. It
 * may still be sitting on a backoff of up to five minutes, though, so without
 * this the tombstone waits an arbitrary number of passes for work that is
 * already finished.
 */
describe('settleRemovedMarks — the backoff a completed signature makes pointless', () => {
  beforeEach(() => {
    nativeState.values = {};
    nativeState.fileSeq = 0;
  });

  /** A session with one sent-then-removed mark, its delete parked on a backoff. */
  async function parkedRemoval(
    loadId: string,
    patch: { sign: string; remove: string }
  ) {
    const session = await loadSession(loadId, 'Pickup', 'vehicle-1');
    const withMark = await enqueueConditionMark(session, { code: 'S' });
    const id = withMark.damages[0]!.id;
    await mutateStore((store) => {
      const stored = store.sessions[withMark.key];
      if (stored) {
        stored.token = 'token-1';
        stored.damages = stored.damages.map((mark) => ({
          ...mark,
          status: 'done' as const,
          remoteId: 'damage_server_1',
        }));
      }
    });
    const removed = await removeConditionMark(
      await loadSession(loadId, 'Pickup', 'vehicle-1'),
      id
    );
    // The REAL command set, minted by the code that mints it in the field. A
    // hand-built `sign-inspection` literal is exactly the degrading test double
    // of C-33 — it drifts from `OfflineCommand` the moment the shape grows.
    await queueInspectionFinish(removed);
    await mutateStore((store) => {
      for (const command of Object.values(store.commands)) {
        if (command.sessionKey !== removed.key) continue;
        if (command.kind === 'delete-damage') {
          command.status = patch.remove as typeof command.status;
          command.attempts = 3;
          command.nextAttemptAt = new Date(Date.now() + 300_000).toISOString();
        }
        if (command.kind === 'upload-damage') command.status = 'done';
        if (command.kind === 'sign-inspection') {
          command.status = patch.sign as typeof command.status;
        }
      }
    });
    return removed.key;
  }

  async function deleteCommand(key: string) {
    return (await listSessionCommands(key)).find(
      (command) => command.kind === 'delete-damage'
    );
  }

  it('makes a parked delete DUE once the signature has landed', async () => {
    const key = await parkedRemoval('load-25', { sign: 'done', remove: 'retryable' });
    await recoverInterruptedCommands();
    const command = await deleteCommand(key);
    expect(command?.nextAttemptAt).toBeNull();
    // `attempts` is never touched, so the retry replays under the SAME
    // requestId and the server's idempotency guard still recognises it.
    expect(command?.attempts).toBe(3);
    expect(command?.status).toBe('retryable');
  });

  it('leaves the backoff alone while the signature is still pending', async () => {
    // Before the signature there is no declaration on the server and nothing
    // has been reconciled, so the delete is still doing real work on its own
    // schedule.
    const key = await parkedRemoval('load-26', { sign: 'queued', remove: 'retryable' });
    await recoverInterruptedCommands();
    expect((await deleteCommand(key))?.nextAttemptAt).not.toBeNull();
  });

  it('never spends the refusal budget of a needs_attention delete', async () => {
    const key = await parkedRemoval('load-27', {
      sign: 'done',
      remove: 'needs_attention',
    });
    await recoverInterruptedCommands();
    expect((await deleteCommand(key))?.nextAttemptAt).not.toBeNull();
  });

  it('never revives a BLOCKED delete, which has its own recovery path', async () => {
    const key = await parkedRemoval('load-28', { sign: 'done', remove: 'blocked' });
    await recoverInterruptedCommands();
    expect((await deleteCommand(key))?.nextAttemptAt).not.toBeNull();
  });
});