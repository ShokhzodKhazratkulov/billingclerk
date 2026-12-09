import { beforeEach, describe, expect, it, vi } from 'vitest';
import { INSPECTION_DAMAGE_CAP } from '@billingclerk/shared/inspection-shared';
import {
  ConditionMarkRejectedError,
  claimCommand,
  completeCommand,
  conditionSummaryForLoad,
  enqueueConditionMark,
  enqueuePhoto,
  listSessionCommands,
  loadSession,
  removeConditionMark,
  replaceConditionMark,
  saveSession,
  type DurableInspectionSession,
} from './repository';
import { mutateStore, removeCommand } from './store';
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

/** Stamp signedAt the way the sync loop does — through the store, not through
 *  saveSession, which deliberately refuses to write outbox-owned fields. */
async function signForTest(key: string) {
  await mutateStore((store) => {
    const session = store.sessions[key];
    if (session) session.signedAt = '2026-08-14T12:00:00.000Z';
  });
}

async function markCommand(session: DurableInspectionSession, entityId: string) {
  const commands = await commandsFor(session);
  return commands.find(
    (command) => command.kind === 'upload-damage' && command.entityId === entityId
  );
}

describe('condition marks — durable model', () => {
  beforeEach(() => {
    nativeState.values = {};
    nativeState.fileSeq = 0;
  });

  it('reads a v2 document written by the shipping app and defaults every new field', async () => {
    // THE STORE VERSION STAYS 2. This is a document the CURRENT app wrote: a
    // damage row with none of the §7 fields and an evidence row with no
    // conditionMarkId. normalizeSession is the migration; a version bump would
    // instead throw "Saved offline data uses an unsupported format" on every
    // installed device.
    nativeState.values[OFFLINE_STORE_KEY] = JSON.stringify({
      version: 2,
      sessions: {
        'load-1:vehicle-1:Pickup': {
          key: 'load-1:vehicle-1:Pickup',
          loadId: 'load-1',
          vehicleId: 'vehicle-1',
          phase: 'Pickup',
          token: null,
          inspectionId: null,
          signerName: null,
          odometer: null,
          conditions: [],
          comments: null,
          signatures: {},
          signatureLocation: null,
          evidence: [
            {
              id: 'photo-1',
              angle: 'left',
              localUri: 'document:///inspection-evidence/load-1/vehicle-1/pickup/photo-1.jpg',
              status: 'done',
              attempts: 1,
              remoteId: 'photo_server_1',
              error: null,
            },
          ],
          damages: [
            {
              id: 'damage-1',
              code: 'S',
              status: 'queued',
              attempts: 0,
              remoteId: null,
              error: null,
            },
          ],
          damageCount: 1,
          finishQueuedAt: null,
          signedAt: null,
          workflowConfirmedAt: null,
          completedAt: null,
          feedback: { answer: null, notes: null, dismissedAt: null, submittedAt: null },
          updatedAt: '2026-08-14T12:00:00.000Z',
        },
      },
      commands: {},
    });

    const session = await loadSession('load-1', 'Pickup', 'vehicle-1');
    expect(session.damages[0]).toMatchObject({
      id: 'damage-1',
      code: 'S',
      area: null,
      note: null,
      view: null,
      x: null,
      y: null,
      anchorEvidenceId: null,
      removedAt: null,
    });
    expect(session.evidence[0]?.conditionMarkId).toBeNull();
    expect(session.damageCount).toBe(1);
  });

  it('derives the visible count instead of carrying it', async () => {
    const session = await loadSession('load-2', 'Pickup', 'vehicle-1');
    const one = await enqueueConditionMark(session, { code: 'S' });
    const two = await enqueueConditionMark(one, { code: 'D' });
    expect(two.damageCount).toBe(2);
    const after = await removeConditionMark(two, two.damages[0]!.id);
    // The removed mark stops counting immediately, whether it was dropped
    // outright or tombstoned.
    expect(after.damageCount).toBe(1);
  });

  it('refuses an anchor that is not on this device, and takes one that is', async () => {
    const session = await loadSession('load-3', 'Pickup', 'vehicle-1');
    const withTwo = await enqueuePhoto(
      await enqueuePhoto(session, 'file:///left.jpg', 'left'),
      'file:///front.jpg',
      'front'
    );
    const second = withTwo.evidence[1]!;

    await expect(
      enqueueConditionMark(withTwo, { code: 'S', anchorEvidenceId: 'photo-that-never-was' })
    ).rejects.toBeInstanceOf(ConditionMarkRejectedError);

    const saved = await enqueueConditionMark(withTwo, {
      code: 'S',
      anchorEvidenceId: second.id,
    });
    expect(saved.damages[0]?.anchorEvidenceId).toBe(second.id);
  });

  it('refuses to anchor a mark to another mark’s close-up', async () => {
    // Anchoring to a close-up makes the chain cyclic: the mark waits on a photo
    // that is itself waiting on a mark, and both sit ineligible forever.
    const session = await loadSession('load-4', 'Pickup', 'vehicle-1');
    const withRequired = await enqueuePhoto(session, 'file:///left.jpg', 'left');
    const withMark = await enqueueConditionMark(withRequired, { code: 'S' });
    const withCloseUp = await enqueuePhoto(
      withMark,
      'file:///closeup.jpg',
      null,
      withMark.damages[0]!.id
    );
    const closeUp = withCloseUp.evidence[1]!;
    expect(closeUp.conditionMarkId).toBe(withMark.damages[0]!.id);

    await expect(
      enqueueConditionMark(withCloseUp, { code: 'D', anchorEvidenceId: closeUp.id })
    ).rejects.toBeInstanceOf(ConditionMarkRejectedError);

    // The required-angle photo is accepted as an anchor.
    const ok = await enqueueConditionMark(withCloseUp, {
      code: 'D',
      anchorEvidenceId: withCloseUp.evidence[0]!.id,
    });
    expect(ok.damages).toHaveLength(2);
  });

  it('refuses a partial view/x/y trio before it can become a 400 at the wire', async () => {
    const session = await loadSession('load-5', 'Pickup', 'vehicle-1');
    await expect(
      enqueueConditionMark(session, { code: 'S', view: 'left' })
    ).rejects.toBeInstanceOf(ConditionMarkRejectedError);
    await expect(
      enqueueConditionMark(session, { code: 'S', x: 0.4, y: 0.6 })
    ).rejects.toBeInstanceOf(ConditionMarkRejectedError);
    const ok = await enqueueConditionMark(session, {
      code: 'S',
      view: 'left',
      x: 0.4,
      y: 0.6,
      area: 'Left front door',
    });
    expect(ok.damages[0]).toMatchObject({ view: 'left', x: 0.4, y: 0.6 });
  });

  it('refuses at the cap locally, with no command minted', async () => {
    // A breach the server discovers is a 409, which classifies as blocked,
    // which is terminal. "Save & mark another" on a hail-damaged car reaches
    // 100, so the refusal has to happen here.
    const session = await loadSession('load-6', 'Pickup', 'vehicle-1');
    const full: DurableInspectionSession = {
      ...session,
      damages: Array.from({ length: INSPECTION_DAMAGE_CAP }, (_, index) => ({
        id: `mark-${index}`,
        code: 'S' as const,
        area: null,
        note: null,
        view: null,
        x: null,
        y: null,
        anchorEvidenceId: null,
        removedAt: null,
        status: 'queued' as const,
        attempts: 0,
        remoteId: null,
        error: null,
      })),
    };
    const stored = await saveSession(full);
    await expect(enqueueConditionMark(stored, { code: 'D' })).rejects.toBeInstanceOf(
      ConditionMarkRejectedError
    );
    const commands = await commandsFor(stored);
    expect(commands.filter((command) => command.kind === 'upload-damage')).toHaveLength(0);
  });

  it('refuses every condition edit once the inspection is signed', async () => {
    const session = await loadSession('load-7', 'Pickup', 'vehicle-1');
    const withMark = await enqueueConditionMark(session, { code: 'S' });
    await signForTest(withMark.key);
    const signed = await loadSession('load-7', 'Pickup', 'vehicle-1');
    await expect(enqueueConditionMark(signed, { code: 'D' })).rejects.toBeInstanceOf(
      ConditionMarkRejectedError
    );
    await expect(
      replaceConditionMark(signed, signed.damages[0]!.id, { code: 'D' })
    ).rejects.toBeInstanceOf(ConditionMarkRejectedError);
    await expect(
      removeConditionMark(signed, signed.damages[0]!.id)
    ).rejects.toBeInstanceOf(ConditionMarkRejectedError);
  });
});

describe('condition marks — removing and editing', () => {
  beforeEach(() => {
    nativeState.values = {};
    nativeState.fileSeq = 0;
  });

  it('drops a mark that never left the device, command and all', async () => {
    const session = await loadSession('load-8', 'Pickup', 'vehicle-1');
    const withMark = await enqueueConditionMark(session, { code: 'S' });
    const id = withMark.damages[0]!.id;
    expect(await markCommand(withMark, id)).toBeTruthy();

    const after = await removeConditionMark(withMark, id);
    expect(after.damages).toHaveLength(0);
    expect(await markCommand(after, id)).toBeUndefined();
  });

  it('tombstones a mark whose upload was already attempted, and queues its delete', async () => {
    // claimCommand increments attempts BEFORE the network call, so any attempt
    // means the server may hold a row whose response was lost. The row stays,
    // hidden, until the delete lands.
    const session = await loadSession('load-9', 'Pickup', 'vehicle-1');
    const withMark = await enqueueConditionMark(session, { code: 'S' });
    const id = withMark.damages[0]!.id;
    const command = await markCommand(withMark, id);
    await claimCommand(command!.id);
    const claimed = await loadSession('load-9', 'Pickup', 'vehicle-1');

    const after = await removeConditionMark(claimed, id);
    expect(after.damages).toHaveLength(1);
    expect(after.damages[0]?.removedAt).toBeTruthy();
    expect(after.damageCount).toBe(0);
    const commands = await commandsFor(after);
    expect(commands.map((entry) => entry.kind)).toContain('delete-damage');
    // The original upload command is untouched — re-sending under a NEW
    // requestId is what puts both the wrong mark and the corrected one on the
    // signed document.
    expect(commands.filter((entry) => entry.kind === 'upload-damage')).toHaveLength(1);
  });

  it('unlinks close-ups instead of destroying them', async () => {
    const session = await loadSession('load-10', 'Pickup', 'vehicle-1');
    const withMark = await enqueueConditionMark(
      await enqueuePhoto(session, 'file:///left.jpg', 'left'),
      { code: 'S' }
    );
    const id = withMark.damages[0]!.id;
    const withCloseUp = await enqueuePhoto(withMark, 'file:///closeup.jpg', null, id);
    expect(withCloseUp.evidence).toHaveLength(2);

    const after = await removeConditionMark(withCloseUp, id);
    // The driver took that photo. It stays in the evidence set as an ordinary
    // shot, and its command stays eligible rather than waiting on a mark that
    // no longer exists — which would hold the uploadsDone barrier shut and make
    // the whole inspection unsignable, silently.
    expect(after.evidence).toHaveLength(2);
    expect(after.evidence[1]?.conditionMarkId).toBeNull();
    const commands = await commandsFor(after);
    expect(
      commands.filter((entry) => entry.kind === 'upload-evidence')
    ).toHaveLength(2);
  });

  it('edits an unsent mark in place, keeping its id and re-minting its command', async () => {
    const session = await loadSession('load-11', 'Pickup', 'vehicle-1');
    const withMark = await enqueueConditionMark(
      await enqueuePhoto(session, 'file:///left.jpg', 'left'),
      { code: 'S' }
    );
    const id = withMark.damages[0]!.id;
    const withCloseUp = await enqueuePhoto(withMark, 'file:///closeup.jpg', null, id);
    const before = await markCommand(withCloseUp, id);

    const after = await replaceConditionMark(withCloseUp, id, {
      code: 'SC',
      note: 'scuff, not a scratch',
    });

    // Same id: the close-up is still attached to the observation it documents.
    expect(after.damages).toHaveLength(1);
    expect(after.damages[0]?.id).toBe(id);
    expect(after.damages[0]?.code).toBe('SC');
    expect(after.evidence[1]?.conditionMarkId).toBe(id);
    // New command, therefore a new requestId — the server compares the whole
    // payload for a replayed clientMutationId, so re-sending an edited payload
    // under the old identity is a 409, which is terminal.
    const next = await markCommand(after, id);
    expect(next?.requestId).not.toBe(before?.requestId);
    expect(next?.attempts).toBe(0);
  });

  it('will not drop a command that has been attempted, whatever the caller asks', async () => {
    // The store-level half of the rule, tested directly: claimCommand increments
    // attempts BEFORE the network call, so attempts >= 1 means a request may
    // have reached the server and committed a row whose response was lost.
    // Dropping the command there re-sends an edited payload under a NEW
    // clientMutationId — the original row survives, unreferenced and
    // undeletable, and the signed BOL prints both marks.
    const session = await loadSession('load-11b', 'Pickup', 'vehicle-1');
    const withMark = await enqueueConditionMark(session, { code: 'S' });
    const id = withMark.damages[0]!.id;

    expect(
      await mutateStore((store) => removeCommand(store, withMark.key, 'upload-damage', id))
    ).toBe(true);

    const again = await enqueueConditionMark(
      await loadSession('load-11b', 'Pickup', 'vehicle-1'),
      { code: 'D' }
    );
    const secondId = again.damages.find((mark) => mark.code === 'D')!.id;
    const command = await markCommand(again, secondId);
    await claimCommand(command!.id);

    expect(
      await mutateStore((store) => removeCommand(store, again.key, 'upload-damage', secondId))
    ).toBe(false);
    expect(await markCommand(await loadSession('load-11b', 'Pickup', 'vehicle-1'), secondId))
      .toBeTruthy();
  });

  it('takes the tombstone branch when the response was lost, not the in-place one', async () => {
    // attempts >= 1 with no remoteId is the whole offline failure region: every
    // app kill mid-POST, every lost response, every 5xx. Editing there must not
    // rewrite the row in place, because the server may already hold it.
    const session = await loadSession('load-11c', 'Pickup', 'vehicle-1');
    const withMark = await enqueueConditionMark(session, { code: 'S' });
    const id = withMark.damages[0]!.id;
    const command = await markCommand(withMark, id);
    await claimCommand(command!.id);
    const inFlight = await loadSession('load-11c', 'Pickup', 'vehicle-1');
    expect(inFlight.damages[0]?.remoteId).toBeNull();

    const after = await replaceConditionMark(inFlight, id, { code: 'SC' });

    expect(after.damages).toHaveLength(2);
    expect(after.damages.find((mark) => mark.id === id)?.removedAt).toBeTruthy();
    expect(after.damages.find((mark) => !mark.removedAt)?.code).toBe('SC');
    // The original command keeps its identity so a retry replays instead of
    // creating a second row.
    const original = await markCommand(after, id);
    expect(original?.requestId).toBe(command!.requestId);
  });

  it('replaces a transmitted mark with an independent row and retires the original', async () => {
    const session = await loadSession('load-12', 'Pickup', 'vehicle-1');
    const withMark = await enqueueConditionMark(
      await enqueuePhoto(session, 'file:///left.jpg', 'left'),
      { code: 'S' }
    );
    const id = withMark.damages[0]!.id;
    const withCloseUp = await enqueuePhoto(withMark, 'file:///closeup.jpg', null, id);
    const command = await markCommand(withCloseUp, id);
    await claimCommand(command!.id);
    await completeCommand(command!.id, { resultId: 'damage_server_1' });
    const sent = await loadSession('load-12', 'Pickup', 'vehicle-1');

    const after = await replaceConditionMark(sent, id, { code: 'D' });
    const replacement = after.damages.find((mark) => !mark.removedAt);
    expect(after.damages).toHaveLength(2);
    expect(after.damages.find((mark) => mark.id === id)?.removedAt).toBeTruthy();
    expect(replacement?.code).toBe('D');
    expect(replacement?.id).not.toBe(id);
    // The close-up had not uploaded, so it follows the observation.
    expect(after.evidence[1]?.conditionMarkId).toBe(replacement?.id);
    const kinds = (await commandsFor(after)).map((entry) => entry.kind);
    expect(kinds).toContain('delete-damage');
  });

  it('handles a queued mark and a transmitted mark removed in the same session', async () => {
    const session = await loadSession('load-13', 'Pickup', 'vehicle-1');
    const first = await enqueueConditionMark(session, { code: 'S' });
    const both = await enqueueConditionMark(first, { code: 'D' });
    const [queuedMark, sentMark] = both.damages;
    const sentCommand = await markCommand(both, sentMark!.id);
    await claimCommand(sentCommand!.id);
    await completeCommand(sentCommand!.id, { resultId: 'damage_server_2' });

    const afterFirst = await removeConditionMark(
      await loadSession('load-13', 'Pickup', 'vehicle-1'),
      queuedMark!.id
    );
    const afterBoth = await removeConditionMark(afterFirst, sentMark!.id);

    expect(afterBoth.damageCount).toBe(0);
    expect(afterBoth.damages.map((mark) => mark.id)).toEqual([sentMark!.id]);
    const commands = await commandsFor(afterBoth);
    expect(
      commands.find(
        (entry) => entry.kind === 'upload-damage' && entry.entityId === queuedMark!.id
      )
    ).toBeUndefined();
    expect(
      commands.find(
        (entry) => entry.kind === 'delete-damage' && entry.entityId === sentMark!.id
      )
    ).toBeTruthy();
  });
});

describe('conditionSummaryForLoad', () => {
  beforeEach(() => {
    nativeState.values = {};
    nativeState.fileSeq = 0;
  });

  it('counts marks for one load and phase only, scoped to the current manifest', async () => {
    const clean = await loadSession('load-16', 'Pickup', 'vehicle-a');
    await saveSession(clean);
    const marked = await loadSession('load-16', 'Pickup', 'vehicle-b');
    const withTwo = await enqueueConditionMark(
      await enqueueConditionMark(marked, { code: 'S' }),
      { code: 'D' }
    );
    expect(withTwo.damages).toHaveLength(2);
    // A different phase and a different load must not leak into the count.
    await enqueueConditionMark(
      await loadSession('load-16', 'Delivery', 'vehicle-a'),
      { code: 'CR' }
    );
    await enqueueConditionMark(
      await loadSession('load-other', 'Pickup', 'vehicle-a'),
      { code: 'CR' }
    );

    expect(
      await conditionSummaryForLoad('load-16', 'Pickup', ['vehicle-a', 'vehicle-b'])
    ).toEqual({ marks: 2, vehiclesWithMarks: 1, signedVehicles: 0, attestedVehicles: 0 });
  });

  it('ignores a session whose vehicle is no longer on the load', async () => {
    // Dispatch swapped the manifest after the driver started. The stale session
    // must not contribute marks, and it must not satisfy any count.
    const swappedOut = await loadSession('load-17', 'Pickup', 'vehicle-old');
    await enqueueConditionMark(swappedOut, { code: 'S' });
    const current = await loadSession('load-17', 'Pickup', 'vehicle-new');
    await saveSession(current);

    expect(await conditionSummaryForLoad('load-17', 'Pickup', ['vehicle-new'])).toEqual({
      marks: 0,
      vehiclesWithMarks: 0,
      signedVehicles: 0,
      attestedVehicles: 0,
    });
    // With no manifest at all — a legacy single-VIN load — every session counts.
    expect(await conditionSummaryForLoad('load-17', 'Pickup', [])).toEqual({
      marks: 1,
      vehiclesWithMarks: 1,
      signedVehicles: 0,
      attestedVehicles: 0,
    });
  });

  it('counts a signed session, which is the only local evidence of an inspection', async () => {
    const session = await loadSession('load-18', 'Pickup', 'vehicle-a');
    await saveSession(session);
    await signForTest(session.key);
    expect(await conditionSummaryForLoad('load-18', 'Pickup', ['vehicle-a'])).toEqual({
      marks: 0,
      vehiclesWithMarks: 0,
      signedVehicles: 1,
      attestedVehicles: 0,
    });
  });
});
