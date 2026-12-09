/**
 * Refusal half of the offline-command suite.
 *
 * Split out of repository.test.ts, which crossed the 600-line ceiling. Same
 * modules under test; this file owns what happens when the SERVER refuses a
 * command rather than failing to receive it — the retry timer, the summaries,
 * the installed-base recovery, and the durable-schema backfill those depend on.
 *
 * These are separated from the rest because they share one property: each pins
 * a failure that leaves tsc and the rest of vitest completely green.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  claimCommand,
  clearRefusalBackoff,
  deferCommand,
  enqueuePhoto,
  listSessionCommands,
  loadSession,
  nextInspectionRetryAt,
  offlineLoadSummaries,
  resumeRefusedWorkflowCommands,
} from './repository';
import { actorScopedKey, bindActorScope } from '@/lib/actor-scope';

// The durable stores are per-actor (src/lib/actor-scope.ts). A suite that
// touches one has to say which signed-in actor it runs as, and address the
// document by the SCOPED key the store actually writes.
const ACTOR_UNDER_TEST = { userId: 'user-under-test', orgId: 'org-under-test' };
bindActorScope(ACTOR_UNDER_TEST);
const OFFLINE_STORE_KEY = actorScopedKey('billingclerk.offline.store.v2', ACTOR_UNDER_TEST);

const nativeState = vi.hoisted(() => ({
  values: {} as Record<string, string>,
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
      this.uri = children.length
        ? `${base?.replace(/\/$/, '')}/${children.join('/')}`
        : (base ?? '');
    }
    create() {}
    delete() {}
  }
  class File {
    uri: string;
    exists = true;
    constructor(...parts: (string | { uri: string })[]) {
      const [base, ...children] = parts.map((part) =>
        typeof part === 'string' ? part : part.uri
      );
      this.uri = children.length
        ? `${base?.replace(/\/$/, '')}/${children.join('/')}`
        : (base ?? '');
    }
    async copy() {}
    delete() {}
  }
  return { Directory, File, Paths: { document: { uri: 'document:///' } } };
});

const LEGACY_SESSION_KEY = 'load-1:legacy:Pickup';

/**
 * A command row as an older build wrote it: no reason, no detail, no
 * refusalResumedAt, no blockedAuthenticationKey.
 *
 * Deliberately NOT typed as OfflineCommand — the entire point is that those
 * keys are absent, which is the one shape no other fixture in the suite has.
 */
function legacyCommand(id: string, kind: string, errorCode: string) {
  return {
    id,
    sessionKey: LEGACY_SESSION_KEY,
    kind,
    entityId: null,
    requestId: `ios-${kind}-${id}`,
    status: 'blocked',
    attempts: 3,
    nextAttemptAt: null,
    errorCode,
    error: 'Refused before this build shipped.',
    resultId: null,
    createdAt: '2026-07-27T12:00:00.000Z',
    updatedAt: '2026-07-27T12:00:00.000Z',
    completedAt: null,
  };
}

function seedLegacyStore(commands: Record<string, unknown>): void {
  nativeState.values[OFFLINE_STORE_KEY] = JSON.stringify({
    version: 2,
    sessions: {},
    commands,
  });
}

/** A queued photo command, claimed once, ready to be deferred. */
async function claimedPhotoCommand() {
  const session = await loadSession('load-1', 'Pickup', null);
  const saved = await enqueuePhoto(session, 'file:///selected.jpg', 'front');
  const [command] = await listSessionCommands(saved.key);
  await claimCommand(command.id);
  return { id: command.id, sessionKey: saved.key };
}

describe('server refusals', () => {
  beforeEach(() => {
    nativeState.values = {};
  });

  it('arms the retry timer for a needs_attention command', async () => {
    // The single thing standing between this feature and being inert on a
    // truck. nextInspectionRetryAt is the only feeder of the app's self-retry
    // timer; filtering it to `retryable` alone writes the backoff and never
    // reads it, and every other test in the repo still passes.
    const command = await claimedPhotoCommand();
    await deferCommand(command.id, {
      status: 'needs_attention',
      errorCode: 'http_409',
      error: 'Complete the vehicle inspection before continuing.',
      nextAttemptAt: '2026-07-27T12:00:04.000Z',
      reason: 'inspection_missing',
    });

    await expect(nextInspectionRetryAt()).resolves.toBe('2026-07-27T12:00:04.000Z');
  });

  it('counts a refusal as needing attention, and names its reason', async () => {
    const command = await claimedPhotoCommand();
    await deferCommand(command.id, {
      status: 'needs_attention',
      errorCode: 'http_422',
      error: 'Pickup inspection is missing required evidence.',
      nextAttemptAt: '2026-07-27T12:00:04.000Z',
      reason: 'insufficient_evidence',
      detail: { missingAngles: ['front'] },
    });

    await expect(offlineLoadSummaries()).resolves.toEqual({
      'load-1': {
        // Still pending: the workflow panel gates its whole banner on `pending`,
        // so making these exclusive would render nothing at all for a refusal.
        pending: 1,
        blocked: 0,
        syncing: 0,
        needsAttention: 1,
        // Zero, and that is the distinction this field exists for: a REFUSED
        // command is a real backlog the driver may have to act on, whereas an
        // unasserted confirm is one the closeout gate is deliberately holding.
        awaitingCloseout: 0,
        reason: 'insufficient_evidence',
        // The angles the server named travel WITH the reason, or the closeout
        // cannot say which photo is owed — `missingAnglesFromDetail` reads
        // exactly this. And the server's own prose rides along as the fallback
        // for a reason a newer server grew and this build has no copy for.
        reasonDetail: { missingAngles: ['front'] },
        reasonError: 'Pickup inspection is missing required evidence.',
        // Whose row those three fields came from. This queue only ever records
        // a needs-attention reason; the marker is what stops a consumer that
        // branches on `blocked` first from printing these words over a refusal
        // it is not reporting (D-2026-0909-8).
        reasonStatus: 'needs_attention',
      },
    });
  });

  it('does not carry a stale refusal reason into an unrelated failure', async () => {
    // deferCommand builds its next row by spread. Left to the spread, a
    // cod_unresolved reason outlives its refusal and is printed beside a plain
    // network timeout.
    const command = await claimedPhotoCommand();
    await deferCommand(command.id, {
      status: 'needs_attention',
      errorCode: 'http_409',
      error: 'Report the COD outcome.',
      reason: 'cod_unresolved',
      detail: { some: 'payload' },
    });
    await claimCommand(command.id);
    await deferCommand(command.id, {
      status: 'retryable',
      errorCode: 'network_unreachable',
      error: 'Offline.',
      nextAttemptAt: '2026-07-27T12:00:04.000Z',
    });

    expect(await listSessionCommands(command.sessionKey)).toEqual([
      expect.objectContaining({
        id: command.id,
        status: 'retryable',
        errorCode: 'network_unreachable',
        reason: null,
        detail: null,
      }),
    ]);
  });

  it('resets the refusal budget when the failure is not a refusal', async () => {
    // A refusal followed by a network drop is not two refusals. Counting it as
    // one marches a genuinely-waiting command toward the terminal cliff on the
    // strength of bad signal alone.
    const command = await claimedPhotoCommand();
    await deferCommand(command.id, {
      status: 'needs_attention',
      errorCode: 'http_409',
      error: 'Complete the vehicle inspection before continuing.',
      reason: 'inspection_missing',
      refusalAttempts: 3,
    });
    expect((await listSessionCommands(command.sessionKey))[0].refusalAttempts).toBe(3);

    await claimCommand(command.id);
    await deferCommand(command.id, {
      status: 'retryable',
      errorCode: 'network_unreachable',
      error: 'Offline.',
      nextAttemptAt: '2026-07-27T12:00:04.000Z',
    });

    const [afterNetworkFailure] = await listSessionCommands(command.sessionKey);
    expect(afterNetworkFailure.refusalAttempts).toBe(0);
    // The lifetime attempt count is NOT reset — the backoff curve still rides
    // on it, so a long-lived command keeps its five-minute ceiling.
    expect(afterNetworkFailure.attempts).toBe(2);
  });

  it('clears the refusal backoff only for the driver-initiated retry', async () => {
    const command = await claimedPhotoCommand();
    await deferCommand(command.id, {
      status: 'needs_attention',
      errorCode: 'http_409',
      error: 'Complete the vehicle inspection before continuing.',
      nextAttemptAt: '2999-01-01T00:00:00.000Z',
      reason: 'inspection_missing',
    });

    expect(await clearRefusalBackoff()).toBe(1);
    const [cleared] = await listSessionCommands(command.sessionKey);
    expect(cleared.nextAttemptAt).toBeNull();
    expect(cleared.status).toBe('needs_attention');
    // attempts is untouched, so the ceiling still ends a refusal that will never
    // clear no matter how many times the driver taps Sync.
    expect(cleared.attempts).toBe(1);

    // Nothing left on a backoff, and a `retryable` command's backoff is not the
    // driver's to clear.
    expect(await clearRefusalBackoff()).toBe(0);
  });

  it('clears only the load whose button was pressed', async () => {
    // Unscoped, a tap on load A re-fires load B's refusal too — spending B's
    // refusal budget on an intention the driver never had, for a load they may
    // not even be near. That is how a bounded ceiling gets drained by unrelated
    // taps and a waiting command dies early.
    const first = await claimedPhotoCommand();
    await deferCommand(first.id, {
      status: 'needs_attention',
      errorCode: 'http_409',
      error: 'Complete the vehicle inspection before continuing.',
      nextAttemptAt: '2999-01-01T00:00:00.000Z',
      reason: 'inspection_missing',
    });

    const otherSession = await loadSession('load-2', 'Pickup', null);
    const otherSaved = await enqueuePhoto(
      otherSession,
      'file:///other.jpg',
      'front'
    );
    const [otherCommand] = await listSessionCommands(otherSaved.key);
    await claimCommand(otherCommand.id);
    await deferCommand(otherCommand.id, {
      status: 'needs_attention',
      errorCode: 'http_409',
      error: 'Complete the vehicle inspection before continuing.',
      nextAttemptAt: '2999-01-01T00:00:00.000Z',
      reason: 'inspection_missing',
    });

    expect(await clearRefusalBackoff('load-1')).toBe(1);
    expect((await listSessionCommands(first.sessionKey))[0].nextAttemptAt).toBeNull();
    expect((await listSessionCommands(otherSaved.key))[0].nextAttemptAt).toBe(
      '2999-01-01T00:00:00.000Z'
    );
  });
});

describe('installed-base recovery', () => {
  beforeEach(() => {
    nativeState.values = {};
  });

  it('defaults the refusal fields on a command row written before this build', async () => {
    // The C-1 site. store.ts casts the parsed blob straight to DurableStore, so
    // tsc cannot see the missing keys, and every other fixture in the suite
    // seeds a fresh store, so no other test can either.
    seedLegacyStore({
      'legacy:confirm-workflow:session': legacyCommand(
        'legacy-command',
        'confirm-workflow',
        'http_409'
      ),
    });

    const [command] = await listSessionCommands(LEGACY_SESSION_KEY);
    expect(command.reason).toBeNull();
    expect(command.detail).toBeNull();
    expect(command.refusalResumedAt).toBeNull();
    expect(command.blockedAuthenticationKey).toBeNull();
  });

  it('resumes only refused confirm-workflow commands, exactly once', async () => {
    seedLegacyStore({
      refused: legacyCommand('refused', 'confirm-workflow', 'http_409'),
      upload: legacyCommand('upload', 'upload-evidence', 'http_409'),
      auth: legacyCommand('auth', 'confirm-workflow', 'authentication_required'),
      live: {
        ...legacyCommand('live', 'confirm-workflow', 'http_503'),
        status: 'retryable',
      },
    });

    expect(await resumeRefusedWorkflowCommands()).toBe(1);

    const byId = new Map(
      (await listSessionCommands(LEGACY_SESSION_KEY)).map((row) => [row.id, row])
    );
    expect(byId.get('refused')).toMatchObject({
      status: 'queued',
      errorCode: null,
      error: null,
      reason: null,
      nextAttemptAt: null,
    });
    expect(byId.get('refused')?.refusalResumedAt).not.toBeNull();
    // The requestId is the server's idempotency key. Re-minting it would make
    // the retry a second command rather than the same one, and the server would
    // have no ledger row to hand back.
    expect(byId.get('refused')?.requestId).toBe('ios-confirm-workflow-refused');
    expect(byId.get('refused')?.createdAt).toBe('2026-07-27T12:00:00.000Z');

    // An upload 409 is a photo-cap or signed-phase conflict, genuinely terminal,
    // and settleRemovedMarks reads `blocked` on upload-damage to decide whether
    // a tombstone may retire. Widening the kind filter changes that too.
    expect(byId.get('upload')?.status).toBe('blocked');
    expect(byId.get('auth')?.status).toBe('blocked');
    expect(byId.get('live')?.status).toBe('retryable');

    // Idempotent across relaunch: sync re-runs on mount, on every foreground, on
    // every network flip and on every retry tick. Without the durable marker
    // this is an unbounded request loop the driver cannot see.
    expect(await resumeRefusedWorkflowCommands()).toBe(0);
  });
});
