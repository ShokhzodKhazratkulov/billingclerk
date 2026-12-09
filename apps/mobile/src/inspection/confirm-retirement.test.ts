/**
 * The sibling confirm, retired against the REAL store.
 *
 * `confirm-supersede.test.ts` proves the predicate. This proves the thing that
 * actually reaches a driver: two vehicles on one load, both confirms queued,
 * one wins — and the loser stops lighting the refusal banner without anything
 * claiming a round trip that never happened.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  listSessionCommands,
  loadSession,
  queueInspectionFinish,
  type DurableInspectionSession,
} from './repository';
import { deferCommand, retireSupersededConfirms } from './command-repository';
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

async function confirmOf(session: DurableInspectionSession) {
  const commands = await listSessionCommands(session.key);
  return commands.find((command) => command.kind === 'confirm-workflow');
}

/** A vehicle session with its finish queued, which is what mints the confirm. */
async function queuedVehicle(loadId: string, vehicleId: string) {
  const session = await loadSession(loadId, 'Pickup', vehicleId);
  return queueInspectionFinish(session);
}

/** The refusal a losing sibling actually receives once the load has advanced. */
async function refuseAsInvalidState(session: DurableInspectionSession) {
  const confirm = await confirmOf(session);
  return deferCommand(confirm!.id, {
    status: 'needs_attention',
    errorCode: 'http_409',
    error: 'Load is not in the expected state.',
    nextAttemptAt: new Date(Date.now() + 300_000).toISOString(),
    blockedAuthenticationKey: null,
    reason: 'invalid_state',
    detail: null,
    refusalAttempts: 1,
  });
}

beforeEach(() => {
  nativeState.values = {};
  nativeState.fileSeq = 0;
});

describe('retireSupersededConfirms', () => {
  it('retires the losing sibling once the load has advanced past pickup', async () => {
    const first = await queuedVehicle('load-1', 'vehicle-1');
    const second = await queuedVehicle('load-1', 'vehicle-2');
    await refuseAsInvalidState(second);

    expect((await confirmOf(second))?.status).toBe('needs_attention');

    const retired = await retireSupersededConfirms('load-1', 'PickupInspected');

    // Both vehicles' confirms are superseded by the one advance — the load only
    // moves once, and neither queued request can ever be accepted now.
    expect(retired).toBe(2);
    const loser = await confirmOf(second);
    expect(loser?.status).toBe('done');
    expect(loser?.supersededAt).toBeTruthy();
    // The banner reads these. A stale reason keeps it lit on a healthy load.
    expect(loser?.reason).toBeNull();
    expect(loser?.errorCode).toBeNull();
    expect(loser?.error).toBeNull();
    void first;
  });

  it('never claims this session’s confirm was accepted', async () => {
    const session = await queuedVehicle('load-2', 'vehicle-1');
    await retireSupersededConfirms('load-2', 'PickupInspected');

    const commands = await listSessionCommands(session.key);
    const confirm = commands.find((command) => command.kind === 'confirm-workflow');
    expect(confirm?.supersededAt).toBeTruthy();
    // The load advanced; THIS request never reached the server. Stamping
    // workflowConfirmedAt here would be the app claiming a round trip it never
    // made — the same class as summing confirmed with locally-accounted.
    const { loadSessionByKey } = await import('./repository');
    const stored = await loadSessionByKey(session.key);
    expect(stored?.workflowConfirmedAt ?? null).toBeNull();
  });

  it('leaves a confirm alone while the load is still short of the target', async () => {
    const session = await queuedVehicle('load-3', 'vehicle-1');

    expect(await retireSupersededConfirms('load-3', 'VinVerified')).toBe(0);
    expect((await confirmOf(session))?.status).not.toBe('done');
    expect((await confirmOf(session))?.supersededAt).toBeNull();
  });

  it('does not touch another load’s commands', async () => {
    const mine = await queuedVehicle('load-4', 'vehicle-1');
    const theirs = await queuedVehicle('load-5', 'vehicle-1');

    expect(await retireSupersededConfirms('load-4', 'Completed')).toBe(1);
    expect((await confirmOf(mine))?.status).toBe('done');
    expect((await confirmOf(theirs))?.status).not.toBe('done');
  });

  it('is idempotent, because sync re-runs on every foreground and network flip', async () => {
    await queuedVehicle('load-6', 'vehicle-1');

    expect(await retireSupersededConfirms('load-6', 'PickupInspected')).toBe(1);
    expect(await retireSupersededConfirms('load-6', 'PickupInspected')).toBe(0);
  });

  it('retires nothing on a cancelled load', async () => {
    const session = await queuedVehicle('load-7', 'vehicle-1');

    // Cancellation is a different question. Retiring here would silently drop a
    // driver's advance on a load whose fate is not actually settled by us.
    expect(await retireSupersededConfirms('load-7', 'Cancelled')).toBe(0);
    expect((await confirmOf(session))?.supersededAt).toBeNull();
  });
});
