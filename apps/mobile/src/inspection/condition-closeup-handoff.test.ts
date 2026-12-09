/**
 * The diagram → camera → diagram round trip.
 *
 * Split out of condition-repository.test.ts, which is at the 600-line ceiling;
 * same modules under test. This file owns ONE thing: the mark id that travels
 * to the camera as a route param and comes back as a close-up photo.
 *
 * It is the highest-consequence value in the condition rebuild.
 * `upload-evidence` sits inside the `uploadsDone` barrier, so a close-up
 * attached to a mark that no longer exists does not merely fail — it holds the
 * inspection unsignable, silently, with a pending count that never drains. Both
 * branches of `replaceConditionMark` are exercised because only one of them
 * keeps the id.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ConditionMarkRejectedError,
  claimCommand,
  completeCommand,
  enqueueConditionMark,
  enqueuePhoto,
  listSessionCommands,
  liveConditionMarks,
  loadSession,
  replaceConditionMark,
  type DurableInspectionSession,
} from './repository';
import { resolveSavedMarkId } from './condition-diagram-contract';
import { dependencyReady, nextEligibleCommand } from './sync-contract';
import { mutateStore } from './store';
import { bindActorScope } from '@/lib/actor-scope';

// The durable stores are per-actor (src/lib/actor-scope.ts). A suite that
// touches one has to say which signed-in actor it runs as, and address the
// document by the SCOPED key the store actually writes.
const ACTOR_UNDER_TEST = { userId: 'user-under-test', orgId: 'org-under-test' };
bindActorScope(ACTOR_UNDER_TEST);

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
    size = 2048;
    md5: string;
    constructor(...parts: (string | { uri: string })[]) {
      const [base, ...children] = parts.map((part) =>
        typeof part === 'string' ? part : part.uri
      );
      this.uri = children.length
        ? `${base?.replace(/\/$/, '')}/${children.join('/')}`
        : (base ?? '');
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

describe('close-up ids across the camera hand-off', () => {
  beforeEach(() => {
    nativeState.values = {};
    nativeState.fileSeq = 0;
  });

  it('keeps a never-sent mark attachable, and releases the close-up once it lands', async () => {
    const session = await loadSession('load-19', 'Pickup', 'vehicle-1');
    const withMark = await enqueueConditionMark(session, { code: 'S' });
    // What the diagram hands the camera: the id read out of the session the
    // repository RETURNED.
    const handOff = resolveSavedMarkId(liveConditionMarks(withMark), null);
    expect(handOff).toBe(withMark.damages[0]!.id);

    const withCloseUp = await enqueuePhoto(
      withMark,
      'file:///closeup.jpg',
      null,
      handOff!
    );
    const closeUp = withCloseUp.evidence.find(
      (item) => item.conditionMarkId === handOff
    );
    expect(closeUp).toBeTruthy();

    const photoCommand = (await commandsFor(withCloseUp)).find(
      (command) =>
        command.kind === 'upload-evidence' && command.entityId === closeUp!.id
    );
    // Held until the mark has a server id — there is no damageId to send yet.
    expect(dependencyReady(withCloseUp, photoCommand!)).toBe(false);

    const markUpload = await markCommand(withCloseUp, handOff!);
    await claimCommand(markUpload!.id);
    await completeCommand(markUpload!.id, { resultId: 'damage_server_9' });
    const landed = await loadSession('load-19', 'Pickup', 'vehicle-1');

    expect(dependencyReady(landed, photoCommand!)).toBe(true);

    // Ready is not the same as chosen. With a token in hand the drain loop must
    // actually PICK the close-up: one photo the loop never selects is an
    // inspection that can never be signed.
    await mutateStore((store) => {
      const stored = store.sessions[landed.key];
      if (stored) stored.token = 'inspection-token-for-test';
    });
    const tokened = await loadSession('load-19', 'Pickup', 'vehicle-1');
    expect(
      nextEligibleCommand(
        tokened,
        await commandsFor(tokened),
        new Date('2026-08-14T12:00:00.000Z')
      )?.entityId
    ).toBe(closeUp!.id);
  });

  it('follows a SENT mark to its replacement, and refuses the stale id outright', async () => {
    const session = await loadSession('load-20', 'Pickup', 'vehicle-1');
    const withMark = await enqueueConditionMark(session, { code: 'S' });
    const originalId = withMark.damages[0]!.id;
    const upload = await markCommand(withMark, originalId);
    await claimCommand(upload!.id);
    await completeCommand(upload!.id, { resultId: 'damage_server_10' });
    const sent = await loadSession('load-20', 'Pickup', 'vehicle-1');

    // The driver edits the code, which on a sent mark tombstones the original
    // and mints a replacement. Anything holding the pre-edit id is now stale.
    const edited = await replaceConditionMark(sent, originalId, { code: 'D' });
    const handOff = resolveSavedMarkId(liveConditionMarks(edited), originalId);
    expect(handOff).not.toBe(originalId);
    expect(handOff).toBe(liveConditionMarks(edited)[0]!.id);

    const withCloseUp = await enqueuePhoto(
      edited,
      'file:///closeup.jpg',
      null,
      handOff!
    );
    expect(
      withCloseUp.evidence.some((item) => item.conditionMarkId === handOff)
    ).toBe(true);

    // And the failure the re-read prevents, proven rather than asserted: the
    // guard fires BEFORE any command is minted, so a cached id is a dead end
    // with the driver standing at the car — not a corrupted record.
    await expect(
      enqueuePhoto(withCloseUp, 'file:///stale.jpg', null, originalId)
    ).rejects.toBeInstanceOf(ConditionMarkRejectedError);
    const after = await loadSession('load-20', 'Pickup', 'vehicle-1');
    expect(
      after.evidence.some((item) => item.conditionMarkId === originalId)
    ).toBe(false);
  });
});
