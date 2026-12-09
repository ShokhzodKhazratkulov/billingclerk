import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiRequestError } from '@/lib/api-error';
import {
  assertStopCloseout,
  enqueueConditionMark,
  enqueuePhoto,
  listSessionCommands,
  loadSession,
  queueInspectionFinish,
  queueInspectionSync,
  removeConditionMark,
} from './repository';
import { declaredRemovedConditionMarkIds } from './sign-declaration';
import { mutateStore } from './store';
import type { DurableInspectionSession } from './store-types';
import { syncInspectionSession } from './sync';
import { bindActorScope } from '@/lib/actor-scope';

// The durable stores are per-actor (src/lib/actor-scope.ts). A suite that
// touches one has to say which signed-in actor it runs as, and address the
// document by the SCOPED key the store actually writes.
const ACTOR_UNDER_TEST = { userId: 'user-under-test', orgId: 'org-under-test' };
bindActorScope(ACTOR_UNDER_TEST);

/** Outbox-owned fields — token, inspectionId, remoteId — are written through
 *  the store, never through saveSession, which merges only the fields a screen
 *  may set. A screen writing its stale snapshot back used to revert every
 *  remoteId a background sync had just earned. */
async function stampSyncedState(key: string, damageRemoteId: string) {
  await mutateStore((store) => {
    const session = store.sessions[key];
    if (!session) return;
    session.token = 'token-1';
    session.inspectionId = 'inspection-1';
    session.damages = session.damages.map((mark) => ({
      ...mark,
      status: 'done' as const,
      remoteId: damageRemoteId,
    }));
  });
}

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
vi.mock('expo-network', () => ({
  getNetworkStateAsync: vi.fn(async () => ({
    isConnected: true,
    isInternetReachable: true,
  })),
}));
vi.mock('./qa', () => ({
  beforeInspectionQaCommand: vi.fn(async () => {}),
  inspectionQaNetworkOffline: vi.fn(async () => false),
  shouldFailNextInspectionStoreWrite: vi.fn(async () => false),
}));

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

const transport = vi.hoisted(() => ({
  uploadEvidence: vi.fn(),
  uploadDamage: vi.fn(),
  deleteDamage: vi.fn(),
  mintInspectionToken: vi.fn(),
  saveInspectionFields: vi.fn(),
  signInspection: vi.fn(),
  submitStopFeedback: vi.fn(),
}));
vi.mock('./transport', () => transport);

function options(executeWorkflow = vi.fn(async () => {})) {
  return {
    authenticationKey: 'auth-1',
    isDemo: false,
    executeWorkflow,
    // Required since R3-4: the demo signature recorder is not optional, so a
    // call site cannot forget it the way `inspection-screen.tsx` did. These
    // cases run `isDemo: false`, where it is never invoked.
    onDemoSigned: () => {},
    onSession: undefined,
  };
}

describe('runInspectionSync — the condition chain drains in ONE pass', () => {
  beforeEach(() => {
    nativeState.values = {};
    nativeState.fileSeq = 0;
    vi.clearAllMocks();
    transport.mintInspectionToken.mockResolvedValue({
      token: 'token-1',
      inspectionId: 'inspection-1',
    });
    let photoSeq = 0;
    transport.uploadEvidence.mockImplementation(async () => {
      photoSeq += 1;
      return `photo_server_${photoSeq}`;
    });
    transport.uploadDamage.mockResolvedValue('damage_server_1');
    transport.deleteDamage.mockResolvedValue(undefined);
  });

  it('drives photo → mark → close-up all the way to done in a single run', async () => {
    // The whole point of the gate. Three commands, each depending on the id the
    // previous one returns, all reaching `done` without a second pass: the
    // session is reloaded at the top of every loop iteration, so a remoteId
    // written in iteration N is visible in N+1.
    const session = await loadSession('load-1', 'Pickup', 'vehicle-1');
    const withAnchor = await enqueuePhoto(session, 'file:///left.jpg', 'left');
    const anchorId = withAnchor.evidence[0]!.id;
    const withMark = await enqueueConditionMark(withAnchor, {
      code: 'S',
      area: 'Left front door',
      view: 'left',
      x: 0.4,
      y: 0.6,
      anchorEvidenceId: anchorId,
    });
    const markId = withMark.damages[0]!.id;
    const withCloseUp = await enqueuePhoto(withMark, 'file:///closeup.jpg', null, markId);
    await queueInspectionSync(withCloseUp);

    const summary = await syncInspectionSession(withCloseUp.key, options());

    const commands = await listSessionCommands(withCloseUp.key);
    expect(commands.every((command) => command.status === 'done')).toBe(true);
    expect(summary.pending).toBe(0);

    // The mark carried the SERVER id of its anchor, not the local one.
    expect(transport.uploadDamage).toHaveBeenCalledTimes(1);
    expect(transport.uploadDamage.mock.calls[0]?.[2]).toBe('photo_server_1');
    // The close-up carried the SERVER id of its mark.
    const closeUpCall = transport.uploadEvidence.mock.calls.find(
      (call) => (call[1] as { angle: string | null }).angle === null
    );
    expect(closeUpCall?.[2]).toBe('damage_server_1');
    // And the required-angle photo carried no link at all.
    const anchorCall = transport.uploadEvidence.mock.calls.find(
      (call) => (call[1] as { angle: string | null }).angle === 'left'
    );
    expect(anchorCall?.[2]).toBeNull();

    const stored = await loadSession('load-1', 'Pickup', 'vehicle-1');
    expect(stored.damages[0]?.remoteId).toBe('damage_server_1');
    expect(stored.evidence.map((item) => item.remoteId)).toEqual([
      'photo_server_1',
      'photo_server_2',
    ]);
  });

  it('never posts a mark before its context photo has landed', async () => {
    // The ordering is not decorative. commandPriority alone does not produce it:
    // `active` is pre-filtered to due queued/retryable commands, so a photo
    // backing off after a 5xx simply drops out and the mark would post first,
    // unlinked, on a legal document.
    const session = await loadSession('load-2', 'Pickup', 'vehicle-1');
    const withAnchor = await enqueuePhoto(session, 'file:///left.jpg', 'left');
    const withMark = await enqueueConditionMark(withAnchor, {
      code: 'S',
      anchorEvidenceId: withAnchor.evidence[0]!.id,
    });
    await queueInspectionSync(withMark);

    const order: string[] = [];
    transport.uploadEvidence.mockImplementation(async () => {
      order.push('photo');
      return 'photo_server_1';
    });
    transport.uploadDamage.mockImplementation(async () => {
      order.push('mark');
      return 'damage_server_1';
    });

    await syncInspectionSession(withMark.key, options());
    expect(order).toEqual(['photo', 'mark']);
  });

  it('a delete-damage command never advances the load', async () => {
    // sync.ts ends in an UNGUARDED fallthrough: any kind with no branch of its
    // own calls executeWorkflow and confirms the inspection, moving the load.
    // A command that removes one condition mark must never be able to do that.
    const executeWorkflow = vi.fn(async () => {});
    const session = await loadSession('load-3', 'Pickup', 'vehicle-1');
    const withMark = await enqueueConditionMark(session, { code: 'S' });
    const markId = withMark.damages[0]!.id;
    await stampSyncedState(withMark.key, 'damage_server_1');
    const sent = await loadSession('load-3', 'Pickup', 'vehicle-1');
    // Retire the upload command the same way a completed sync would.
    const uploadCommands = await listSessionCommands(sent.key);
    expect(uploadCommands).toHaveLength(1);
    const removed = await removeConditionMark(sent, markId);

    await syncInspectionSession(removed.key, options(executeWorkflow));

    expect(transport.deleteDamage).toHaveBeenCalledWith('token-1', 'damage_server_1');
    expect(executeWorkflow).not.toHaveBeenCalled();
  });
});

/**
 * F6, driven end to end through the real scheduler (class C-42).
 *
 * The exact sequence, not a paraphrase of it: a mark lands on the server, the
 * driver removes it, its `delete-damage` takes ONE transient 5xx and backs off,
 * and the sign barrier — which deliberately excludes `delete-damage` so a stuck
 * delete can never cost a signature — lets `sign-inspection` go out behind it.
 * Before this build the server signed with the mark still in the database and
 * the delete's retry then died on the post-sign seal, terminal for the life of
 * the install, leaving a removed mark on a signed legal document.
 */
describe('a delete that loses the race is carried by the signature', () => {
  /** Retire a session's upload commands the way a completed sync would, so the
   *  `uploadsDone` barrier opens and the run reaches save → sign. */
  async function settleUploads(key: string) {
    await mutateStore((store) => {
      for (const command of Object.values(store.commands)) {
        if (command.sessionKey !== key) continue;
        if (command.kind !== 'upload-damage' && command.kind !== 'upload-evidence') {
          continue;
        }
        command.status = 'done';
      }
    });
  }

  beforeEach(() => {
    nativeState.values = {};
    nativeState.fileSeq = 0;
    vi.clearAllMocks();
    transport.mintInspectionToken.mockResolvedValue({
      token: 'token-1',
      inspectionId: 'inspection-1',
    });
    transport.uploadDamage.mockResolvedValue('damage_server_1');
    transport.saveInspectionFields.mockResolvedValue(undefined);
    transport.signInspection.mockResolvedValue(undefined);
  });

  it('DECLARES the removed mark on the signature the delete lost to', async () => {
    const session = await loadSession('load-f6', 'Pickup', 'vehicle-1');
    const withMark = await enqueueConditionMark(session, { code: 'S' });
    const markId = withMark.damages[0]!.id;
    await stampSyncedState(withMark.key, 'damage_server_1');
    await settleUploads(withMark.key);
    const sent = await loadSession('load-f6', 'Pickup', 'vehicle-1');
    const removed = await removeConditionMark(sent, markId);
    await queueInspectionFinish(removed);

    // One transient 5xx. `classifySyncFailure` makes it retryable with a
    // future nextAttemptAt and does NOT stop the run — which is precisely how
    // the signature overtakes it.
    transport.deleteDamage.mockRejectedValue(
      new ApiRequestError(503, 'Service unavailable')
    );

    await syncInspectionSession(removed.key, options());

    expect(transport.signInspection).toHaveBeenCalledTimes(1);
    const signedWith = transport.signInspection.mock
      .calls[0]![0] as DurableInspectionSession;
    // The declaration is built from THIS session, at send time, and it names
    // the mark whose delete is still pending behind the signature.
    expect(declaredRemovedConditionMarkIds(signedWith)).toEqual([
      'damage_server_1',
    ]);
    const afterSign = await listSessionCommands(removed.key);
    const deleteCommand = afterSign.find((c) => c.kind === 'delete-damage');
    expect(deleteCommand?.status).toBe('retryable');
    expect(deleteCommand?.nextAttemptAt).not.toBeNull();
  });

  it('settles the orphaned delete on the NEXT pass instead of stranding it', async () => {
    const session = await loadSession('load-f6b', 'Pickup', 'vehicle-1');
    const withMark = await enqueueConditionMark(session, { code: 'S' });
    const markId = withMark.damages[0]!.id;
    await stampSyncedState(withMark.key, 'damage_server_1');
    await settleUploads(withMark.key);
    const sent = await loadSession('load-f6b', 'Pickup', 'vehicle-1');
    const removed = await removeConditionMark(sent, markId);
    await queueInspectionFinish(removed);
    transport.deleteDamage.mockRejectedValueOnce(
      new ApiRequestError(503, 'Service unavailable')
    );

    await syncInspectionSession(removed.key, options());

    // Pass two. The delete is still on a backoff measured in seconds, so
    // WITHOUT the post-sign backoff release it is not due and this pass skips
    // it entirely — the tombstone would then wait an arbitrary number of passes
    // for work the server has already done.
    transport.deleteDamage.mockResolvedValue(undefined);
    await syncInspectionSession(removed.key, options());

    const settled = await listSessionCommands(removed.key);
    const deleteCommand = settled.find((c) => c.kind === 'delete-damage');
    expect(deleteCommand?.status).toBe('done');
    expect(deleteCommand?.status).not.toBe('blocked');

    // Pass three retires the tombstone itself, so nothing about the removed
    // mark is left on the device either.
    await syncInspectionSession(removed.key, options());
    const stored = await loadSession('load-f6b', 'Pickup', 'vehicle-1');
    expect(stored.damages).toEqual([]);
  });
});

describe('execution-scope authority survives the offline queue', () => {
  beforeEach(() => {
    nativeState.values = {};
    nativeState.fileSeq = 0;
    vi.clearAllMocks();
  });

  it('terminally refuses an old Direct token after dispatch releases the load to a Trip', async () => {
    const session = await loadSession('load-owner-drift', 'Pickup', 'vehicle-1');
    const finished = await queueInspectionFinish(session);
    const ready = await mutateStore((store) => {
      const stored = store.sessions[finished.key]!;
      stored.token = 'direct-token-minted-offline';
      stored.inspectionId = 'inspection-1';
      for (const command of Object.values(store.commands)) {
        if (command.sessionKey !== stored.key) continue;
        if (command.kind !== 'sign-inspection') command.status = 'done';
      }
      return stored;
    });
    transport.signInspection.mockRejectedValue(
      new ApiRequestError(
        409,
        'This inspection is no longer authorized by the current dispatch plan.',
        {
          reason: 'execution_scope_conflict',
          authorityReason: 'execution_owner_changed',
        }
      )
    );

    const summary = await syncInspectionSession(ready.key, options());

    expect(transport.signInspection).toHaveBeenCalledTimes(1);
    expect(summary.blocked).toBe(1);
    const sign = (await listSessionCommands(ready.key)).find(
      (command) => command.kind === 'sign-inspection'
    );
    expect(sign).toMatchObject({
      status: 'blocked',
      reason: 'execution_scope_conflict',
      nextAttemptAt: null,
    });
  });

  it('remints a pre-migration unscoped token without losing captured evidence', async () => {
    const session = await loadSession('load-token-migration', 'Pickup', 'vehicle-1');
    const photographed = await enqueuePhoto(
      { ...session, comments: 'Driver captured this offline.' },
      'file:///front.jpg',
      'front'
    );
    const finished = await queueInspectionFinish(photographed);
    const ready = await mutateStore((store) => {
      const stored = store.sessions[finished.key]!;
      stored.token = 'legacy-unscoped-token';
      stored.inspectionId = 'inspection-1';
      stored.evidence[0] = {
        ...stored.evidence[0]!,
        status: 'done',
        remoteId: 'photo-server-1',
      };
      for (const command of Object.values(store.commands)) {
        if (command.sessionKey !== stored.key) continue;
        if (command.kind !== 'sign-inspection') command.status = 'done';
      }
      return stored;
    });
    transport.signInspection
      .mockRejectedValueOnce(
        new ApiRequestError(404, 'Invalid or expired link', {
          error: 'Invalid or expired link',
        })
      )
      .mockResolvedValueOnce(undefined);
    transport.mintInspectionToken.mockResolvedValue({
      token: 'scoped-token-2',
      inspectionId: 'inspection-1',
    });

    const summary = await syncInspectionSession(ready.key, options());

    expect(transport.mintInspectionToken).toHaveBeenCalledTimes(1);
    expect(transport.signInspection).toHaveBeenCalledTimes(2);
    expect(summary.blocked).toBe(0);
    const stored = await loadSession('load-token-migration', 'Pickup', 'vehicle-1');
    expect(stored.token).toBe('scoped-token-2');
    expect(stored.comments).toBe('Driver captured this offline.');
    expect(stored.evidence[0]).toMatchObject({
      localUri: expect.stringContaining('inspection-evidence'),
      remoteId: 'photo-server-1',
      status: 'done',
    });
  });
});

/**
 * What the outbox actually puts on the wire.
 *
 * This had NO coverage, and a gatekeeper proved the cost: the command string
 * could be swapped for one the server's `z.enum(DRIVER_WORKFLOW_COMMANDS)` does
 * not accept, or the durable `requestId` dropped, and 8,247 tests stayed green.
 * A 400 from that route classifies as `blocked` with `nextAttemptAt: null` —
 * terminal for the life of the install — on the command that completes the load
 * and drives the driver's pay.
 */
describe('the command the confirm puts on the wire', () => {
  beforeEach(() => {
    nativeState.values = {};
    nativeState.fileSeq = 0;
    vi.clearAllMocks();
    transport.mintInspectionToken.mockResolvedValue({
      token: 'token-1',
      inspectionId: 'inspection-1',
    });
  });

  async function releasedConfirm(loadId: string, phase: 'Pickup' | 'Delivery') {
    const session = await loadSession(loadId, phase, 'vehicle-1');
    const finished = await queueInspectionFinish(session);
    await assertStopCloseout(loadId, phase, ['vehicle-1']);
    return mutateStore((store) => {
      const stored = store.sessions[finished.key]!;
      stored.token = 'token-1';
      for (const command of Object.values(store.commands)) {
        if (command.sessionKey !== finished.key) continue;
        if (command.kind !== 'confirm-workflow') command.status = 'done';
      }
      return stored;
    });
  }

  it('sends the command the SERVER accepts, with the durable requestId', async () => {
    const executeWorkflow = vi.fn(async () => {});
    const session = await releasedConfirm('load-wire-1', 'Pickup');
    const confirm = (await listSessionCommands(session.key)).find(
      (command) => command.kind === 'confirm-workflow'
    );

    await syncInspectionSession(session.key, options(executeWorkflow));

    // `confirm-pickup-inspection`, NOT `complete-pickup`. The composite is not
    // in the server's enum and has no executor anywhere in this repository.
    expect(executeWorkflow).toHaveBeenCalledWith(
      'load-wire-1',
      'confirm-pickup-inspection',
      // The requestId is the server's idempotency key. Dropping it turns a
      // retry into a second money write.
      { requestId: confirm!.requestId }
    );
  });

  it('sends the delivery command on a Delivery session', async () => {
    const executeWorkflow = vi.fn(async () => {});
    const session = await releasedConfirm('load-wire-2', 'Delivery');

    await syncInspectionSession(session.key, options(executeWorkflow));

    expect(executeWorkflow).toHaveBeenCalledWith(
      'load-wire-2',
      'confirm-delivery-inspection',
      expect.objectContaining({ requestId: expect.any(String) })
    );
  });

  it('sends NOTHING while the stop is unasserted', async () => {
    const executeWorkflow = vi.fn(async () => {});
    const session = await loadSession('load-wire-3', 'Pickup', 'vehicle-1');
    const finished = await queueInspectionFinish(session);
    const ready = await mutateStore((store) => {
      const stored = store.sessions[finished.key]!;
      stored.token = 'token-1';
      for (const command of Object.values(store.commands)) {
        if (command.sessionKey !== finished.key) continue;
        if (command.kind !== 'confirm-workflow') command.status = 'done';
      }
      return stored;
    });

    await syncInspectionSession(ready.key, options(executeWorkflow));

    expect(executeWorkflow).not.toHaveBeenCalled();
  });
});

describe('the legal name the signature is sent under', () => {
  beforeEach(() => {
    nativeState.values = {};
    vi.clearAllMocks();
    transport.mintInspectionToken.mockResolvedValue({
      token: 'token-1',
      inspectionId: 'inspection-1',
    });
    transport.saveInspectionFields.mockResolvedValue(undefined);
    transport.signInspection.mockResolvedValue(undefined);
  });

  /**
   * D-2026-0909-9. The drain re-read the session and sent `session.signerName`,
   * so a store that lost the driver's typing sent a one-letter consignee name
   * to the server. The drain must send the name the command was minted with.
   */
  it('sends the name stamped at finish, not the one the store came back with', async () => {
    const session = await loadSession('load-name-wire', 'Delivery', 'vehicle-1');
    const withPhoto = await enqueuePhoto(session, 'file:///front.jpg', 'front');
    const finished = await queueInspectionFinish(withPhoto, 'Test Consignee');
    // The concurrent writer wins after the mint: disk now says "T".
    const ready = await mutateStore((store) => {
      const stored = store.sessions[finished.key]!;
      stored.token = 'token-1';
      stored.inspectionId = 'inspection-1';
      stored.signerName = 'T';
      stored.evidence = stored.evidence.map((item) => ({
        ...item,
        status: 'done' as const,
        remoteId: 'photo_server_1',
      }));
      for (const command of Object.values(store.commands)) {
        if (command.sessionKey !== finished.key) continue;
        if (command.kind === 'upload-evidence') command.status = 'done';
      }
      return stored;
    });

    await syncInspectionSession(ready.key, options());

    expect(transport.signInspection).toHaveBeenCalledTimes(1);
    const sentWith = transport.signInspection.mock.calls[0]!;
    expect((sentWith[0] as DurableInspectionSession).signerName).toBe('T');
    expect(sentWith[3]).toBe('Test Consignee');
  });
});
