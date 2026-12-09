/**
 * The 413 recovery, pinned against the store shape the wedged installs actually
 * carry.
 *
 * CONFIRMED PROD DEFECT: inspection photos never landed in prod — 0 rows, ever.
 * A full-resolution camera JPEG exceeds Vercel's ~4.5MB body limit, the edge
 * answers 413 before the handler runs, `classifySyncFailure` reads an unnamed
 * 4xx as `blocked` with `nextAttemptAt: null`, and `nextEligibleCommand`'s
 * `uploadsDone` barrier then holds save/sign/confirm shut for that vehicle for
 * the life of the install.
 *
 * Every fixture here seeds the DURABLE BLOB directly rather than enqueuing
 * through the repository, because the population this code exists for is the
 * pre-upgrade store: rows written by a build that had never heard of the heal.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { listSessionCommands, loadSessionByKey } from './repository';
import { resumeRefusedWorkflowCommands } from './command-repository';
import {
  listOversizedBlockedEvidenceUploads,
  OVERSIZED_UPLOAD_HEAL_THRESHOLD_BYTES,
  requeueOversizedEvidenceUpload,
} from './oversized-upload-recovery';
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
vi.mock('@/lib/runtime-modes', () => ({
  mobileRuntimeModes: { cameraPreview: false, demoMode: false, phase5Qa: false },
}));
vi.mock('expo-file-system', () => {
  class Directory {
    uri = '';
    exists = true;
    create() {}
    delete() {}
  }
  class File {
    uri = '';
    exists = true;
    async copy() {}
    delete() {}
  }
  return { Directory, File, Paths: { document: { uri: 'document:///' } } };
});

const SESSION_KEY = 'load-1:vehicle-1:Pickup';

/** A photo row as the pre-heal build wrote it: full-resolution facts. */
function evidenceRow(id: string) {
  return {
    id,
    angle: 'front',
    // No `inspection-evidence/` marker, so `normalizeSession` leaves the uri
    // alone and the assertions below can name it exactly.
    localUri: `file:///photos/${id}.jpg`,
    status: 'blocked',
    attempts: 2,
    remoteId: null,
    error: 'Request failed (413)',
    digest: 'digest-full-resolution',
    bytes: 9_400_000,
    conditionMarkId: null,
  };
}

function commandRow(
  id: string,
  kind: string,
  entityId: string | null,
  overrides: Record<string, unknown> = {}
) {
  return {
    id,
    sessionKey: SESSION_KEY,
    kind,
    entityId,
    requestId: `ios-${kind}-${id}`,
    status: 'blocked',
    attempts: 2,
    nextAttemptAt: null,
    errorCode: 'http_413',
    error: 'Request failed (413)',
    resultId: null,
    createdAt: '2026-08-01T12:00:00.000Z',
    updatedAt: '2026-08-01T12:00:00.000Z',
    completedAt: null,
    ...overrides,
  };
}

function seedStore(options: {
  evidence?: unknown[];
  damages?: unknown[];
  commands: Record<string, unknown>;
}): void {
  nativeState.values[OFFLINE_STORE_KEY] = JSON.stringify({
    version: 2,
    sessions: {
      [SESSION_KEY]: {
        key: SESSION_KEY,
        loadId: 'load-1',
        vehicleId: 'vehicle-1',
        phase: 'Pickup',
        token: 'token-1',
        inspectionId: 'inspection-1',
        signerName: null,
        signatures: {},
        evidence: options.evidence ?? [evidenceRow('photo-1')],
        damages: options.damages ?? [],
        updatedAt: '2026-08-01T12:00:00.000Z',
      },
    },
    commands: options.commands,
  });
}

async function commandById(id: string) {
  const commands = await listSessionCommands(SESSION_KEY);
  return commands.find((command) => command.id === id) ?? null;
}

beforeEach(() => {
  nativeState.values = {};
});

describe('finding the commands a 413 wedged', () => {
  it('lists a blocked upload-evidence with its file address', async () => {
    seedStore({
      commands: { 'a:upload-evidence:photo-1': commandRow('cmd-1', 'upload-evidence', 'photo-1') },
    });

    await expect(listOversizedBlockedEvidenceUploads()).resolves.toEqual([
      {
        commandId: 'cmd-1',
        localUri: 'file:///photos/photo-1.jpg',
        status: 'blocked',
        stamped: false,
      },
    ]);
  });

  it('lists the OTHER disguise — a retryable network_unreachable', async () => {
    // The edge resets the connection mid-body before the 413 response lands, so
    // React Native's fetch throws a bare TypeError and the classifier records
    // "offline". The drain then re-sends the same full-resolution file forever.
    // Measured live 2026-08-17: sync taps produced zero function invocations
    // while every photo showed FAILED.
    seedStore({
      commands: {
        reset: commandRow('cmd-reset', 'upload-evidence', 'photo-1', {
          status: 'retryable',
          errorCode: 'network_unreachable',
          error: 'Network request failed',
        }),
      },
    });

    await expect(listOversizedBlockedEvidenceUploads()).resolves.toEqual([
      {
        commandId: 'cmd-reset',
        localUri: 'file:///photos/photo-1.jpg',
        status: 'retryable',
        stamped: false,
      },
    ]);
  });

  it('excludes a STAMPED retryable — its re-encode already ran', async () => {
    seedStore({
      commands: {
        done: commandRow('cmd-done', 'upload-evidence', 'photo-1', {
          status: 'retryable',
          errorCode: 'network_unreachable',
          refusalResumedAt: '2026-08-17T12:00:00.000Z',
        }),
      },
    });

    await expect(listOversizedBlockedEvidenceUploads()).resolves.toEqual([]);
  });

  it('LEAVES upload-damage alone, so the tombstone decision is untouched', async () => {
    // `settleRemovedMarks` reads `upload?.status === 'blocked'` on an
    // `upload-damage` command — with `attempts <= 1` and a non-authentication
    // errorCode — to decide a removed mark never reached the database and its
    // tombstone may retire. Flipping such a command to `queued` withdraws that
    // decision silently. Verified in condition-repository.ts:410-415.
    seedStore({
      damages: [
        { id: 'mark-1', code: 'SC', status: 'blocked', attempts: 1, remoteId: null, error: null },
      ],
      commands: {
        'a:upload-damage:mark-1': commandRow('cmd-damage', 'upload-damage', 'mark-1'),
      },
    });

    await expect(listOversizedBlockedEvidenceUploads()).resolves.toEqual([]);
    await expect(requeueOversizedEvidenceUpload('cmd-damage', null)).resolves.toBe(false);
    expect((await commandById('cmd-damage'))?.status).toBe('blocked');
  });

  it('leaves every other blocked errorCode alone', async () => {
    // A 409 is a photo-cap breach and a 422 is a file that is gone from the
    // device. Re-encoding fixes neither, and reviving them puts commands on the
    // radio that can never be accepted.
    seedStore({
      evidence: [evidenceRow('photo-1'), evidenceRow('photo-2')],
      commands: {
        cap: commandRow('cmd-409', 'upload-evidence', 'photo-1', { errorCode: 'http_409' }),
        gone: commandRow('cmd-422', 'upload-evidence', 'photo-2', { errorCode: 'http_422' }),
      },
    });

    await expect(listOversizedBlockedEvidenceUploads()).resolves.toEqual([]);
  });

  it('leaves a command that is not blocked alone', async () => {
    seedStore({
      commands: {
        live: commandRow('cmd-live', 'upload-evidence', 'photo-1', { status: 'retryable' }),
      },
    });

    await expect(listOversizedBlockedEvidenceUploads()).resolves.toEqual([]);
  });

  it('skips a command whose evidence row is gone', async () => {
    // Nothing to heal and no payload to build; `pruneOrphanCommands` retires it.
    seedStore({
      evidence: [],
      commands: { orphan: commandRow('cmd-orphan', 'upload-evidence', 'photo-1') },
    });

    await expect(listOversizedBlockedEvidenceUploads()).resolves.toEqual([]);
  });
});

describe('reviving a healed command', () => {
  it('requeues it, mirrors the session item, and refreshes the stale facts', async () => {
    seedStore({
      commands: { 'a:upload-evidence:photo-1': commandRow('cmd-1', 'upload-evidence', 'photo-1') },
    });

    await expect(
      requeueOversizedEvidenceUpload('cmd-1', {
        localUri: 'file:///photos/photo-1-healed.jpg',
        bytes: 412_000,
        digest: 'digest-downscaled',
      })
    ).resolves.toBe(true);

    const command = await commandById('cmd-1');
    expect(command).toMatchObject({
      status: 'queued',
      // Null, not a backoff: a future nextAttemptAt fails `isDue` and the
      // command sits unselected until something else arms the timer.
      nextAttemptAt: null,
      errorCode: null,
      error: null,
      reason: null,
      detail: null,
      // Untouched, so the replay goes out under the SAME requestId and the
      // server's idempotency ledger still recognises it.
      attempts: 2,
      requestId: 'ios-upload-evidence-cmd-1',
    });
    expect(command?.refusalResumedAt).not.toBeNull();

    const session = await loadSessionByKey(SESSION_KEY);
    // C-2 in reverse: without `updateCommandItem` the command reads healed
    // while the row the thumbnail draws still reads `blocked`.
    //
    // `localUri` is the load-bearing one. The heal writes a SIBLING file and
    // leaves the original alone — an in-place overwrite would be a
    // delete-then-copy over the driver's only copy of legal evidence — so a
    // requeue that did not re-address the row would faithfully resend the same
    // full-resolution bytes and take the same 413, having spent the
    // exactly-once marker to do it.
    expect(session?.evidence[0]).toMatchObject({
      status: 'queued',
      localUri: 'file:///photos/photo-1-healed.jpg',
      bytes: 412_000,
      digest: 'digest-downscaled',
    });
  });

  it('leaves the row addressed at the original when nothing was re-encoded', async () => {
    // The `under-threshold` outcome: the file at the stored address is already
    // sendable, so null facts are right and the address must NOT move.
    seedStore({
      commands: { 'a:upload-evidence:photo-1': commandRow('cmd-1', 'upload-evidence', 'photo-1') },
    });

    await requeueOversizedEvidenceUpload('cmd-1', null);

    const session = await loadSessionByKey(SESSION_KEY);
    expect(session?.evidence[0]?.localUri).toBe('file:///photos/photo-1.jpg');
  });

  it('EXACTLY ONCE, durably — a relaunch cannot resume it a second time', async () => {
    // The whole safety argument. Sync re-runs on mount, on every foreground, on
    // every network flip and on every retry tick, so a photo this client cannot
    // shrink would otherwise be re-encoded, re-sent, re-refused and re-queued
    // forever on a driver's data plan.
    seedStore({
      commands: { 'a:upload-evidence:photo-1': commandRow('cmd-1', 'upload-evidence', 'photo-1') },
    });

    await requeueOversizedEvidenceUpload('cmd-1', {
      localUri: 'file:///photos/photo-1-healed.jpg',
      bytes: 412_000,
      digest: 'd',
    });
    // The retry takes another 413 and blocks again — the state a still-oversized
    // or missing file converges to.
    const store = JSON.parse(nativeState.values[OFFLINE_STORE_KEY]) as {
      commands: Record<string, { status: string; errorCode: string | null }>;
    };
    const key = Object.keys(store.commands)[0];
    store.commands[key].status = 'blocked';
    store.commands[key].errorCode = 'http_413';
    nativeState.values[OFFLINE_STORE_KEY] = JSON.stringify(store);

    // The list now SURFACES the spent-token command (the heal layer's
    // once-per-launch second chance needs to see it), but the DEFAULT requeue
    // still refuses it — the durable stamp is what survives a relaunch.
    await expect(listOversizedBlockedEvidenceUploads()).resolves.toEqual([
      {
        commandId: 'cmd-1',
        localUri: 'file:///photos/photo-1-healed.jpg',
        status: 'blocked',
        stamped: true,
      },
    ]);
    await expect(requeueOversizedEvidenceUpload('cmd-1', null)).resolves.toBe(false);
    expect((await commandById('cmd-1'))?.status).toBe('blocked');

    // The escape the heal layer holds: it may revive a stamped command, and it
    // only does so after MEASURING the file under the threshold, bounded to
    // once per launch by its process-lifetime set.
    await expect(
      requeueOversizedEvidenceUpload('cmd-1', null, { allowStamped: true })
    ).resolves.toBe(true);
    expect((await commandById('cmd-1'))?.status).toBe('queued');
  });

  it('requeues on null facts — the file as stored is already sendable', async () => {
    // Null now means ONE thing: `reencodeOversizedToSibling` answered
    // `under-threshold`. That is a command which would succeed today (the 413
    // predates the capture-time downscale, or an earlier pass shrank the file),
    // so skipping it would leave a healthy inspection permanently unsignable to
    // avoid one request that works. The `failed`/`missing` outcomes no longer
    // reach this function at all — see `oversized-upload-heal.test.ts`.
    seedStore({
      commands: { 'a:upload-evidence:photo-1': commandRow('cmd-1', 'upload-evidence', 'photo-1') },
    });

    await expect(requeueOversizedEvidenceUpload('cmd-1', null)).resolves.toBe(true);
    expect((await commandById('cmd-1'))?.status).toBe('queued');
    // Nothing was re-encoded, so the recorded facts still describe the file.
    const session = await loadSessionByKey(SESSION_KEY);
    expect(session?.evidence[0]).toMatchObject({
      bytes: 9_400_000,
      digest: 'digest-full-resolution',
    });
  });

  it('shares refusalResumedAt with the confirm resume without colliding', async () => {
    // The marker is REUSED rather than newly added, because `readStoreUnsafe`'s
    // command hydration is the only migration commands get and a missed
    // `?? null` there reads back `undefined` behind an `as unknown` cast that
    // tsc cannot see — on exactly the pre-upgrade stores this feature targets.
    // Safe because the two writers' kind filters are disjoint.
    seedStore({
      commands: {
        photo: commandRow('cmd-1', 'upload-evidence', 'photo-1'),
        confirm: commandRow('cmd-confirm', 'confirm-workflow', null, {
          errorCode: 'http_409',
        }),
      },
    });

    await requeueOversizedEvidenceUpload('cmd-1', null);
    // The confirm resume still finds its own command, untouched by the above.
    await expect(resumeRefusedWorkflowCommands()).resolves.toBe(1);
    expect((await commandById('cmd-confirm'))?.status).toBe('queued');
    // And it did not re-touch the photo command, whose marker is already set.
    expect((await commandById('cmd-1'))?.status).toBe('queued');
  });
});

describe('a sign command written before the signerName stamp existed (D-2026-0909-9)', () => {
  it('hydrates the missing key to null, never undefined, so the send falls back to the session name', async () => {
    // `commandRow` is the pre-upgrade row shape: no `signerName` key at all.
    seedStore({ commands: { sign: commandRow('cmd-sign', 'sign-inspection', null) } });
    const command = await commandById('cmd-sign');
    expect(command).not.toBeNull();
    expect(command?.signerName).toBeNull();
    expect(Object.prototype.hasOwnProperty.call(command, 'signerName')).toBe(true);
  });
});

describe('the heal threshold', () => {
  it('sits well under the platform ceiling that produced the 413', async () => {
    // Vercel rejects a request over ~4.5MB, and a photo upload is multipart:
    // the JPEG plus token/clientMutationId/angle/damageId parts and boundaries.
    expect(OVERSIZED_UPLOAD_HEAL_THRESHOLD_BYTES).toBe(2 * 1024 * 1024);
    expect(OVERSIZED_UPLOAD_HEAL_THRESHOLD_BYTES).toBeLessThan(4_500_000 / 2);
  });
});
