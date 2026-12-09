/**
 * The upgrade route for `sign-inspection`, driven end to end through the real
 * scheduler rather than unit-tested one hop at a time.
 *
 * `store.ts`'s `readStoreUnsafe` hydrates a pre-upgrade command's missing
 * `signerName` key to `null` (the `?? null` at the command-migration comment
 * beside D-2026-0909-9), and `transport.ts`'s `signInspection` falls back to
 * the session's own name when the declared name is null
 * (`transport-sign.test.ts`, "falls back to the session for a command queued
 * before the stamp existed"). Neither test drives a REAL pre-upgrade store
 * document — every other fixture in this package seeds a fresh one — through
 * `sync.ts`'s `executeCommand`, which is the one place that reads
 * `command.signerName` off the hydrated row and threads it to the transport
 * call as the fourth argument. This is that missing hop.
 *
 * Seeded directly into the native mock the way
 * `oversized-upload-recovery.test.ts` does (around its `seedStore`
 * helper): the population this guards is rows a build that had never heard
 * of the per-command stamp already wrote, so enqueuing through the repository
 * would produce a document this build itself minted, not the one the upgrade
 * route actually receives.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { bindActorScope, actorScopedKey } from '@/lib/actor-scope';
import { syncInspectionSession } from './sync';
import type { DurableInspectionSession } from './store-types';

const ACTOR_UNDER_TEST = { userId: 'user-pre-upgrade', orgId: 'org-pre-upgrade' };
bindActorScope(ACTOR_UNDER_TEST);
const OFFLINE_STORE_KEY = actorScopedKey(
  'billingclerk.offline.store.v2',
  ACTOR_UNDER_TEST
);
const SESSION_KEY = 'load-pre:vehicle-1:Pickup';

const nativeState = vi.hoisted(() => ({ values: {} as Record<string, string> }));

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

function options() {
  return {
    authenticationKey: 'auth-1',
    isDemo: false,
    executeWorkflow: vi.fn(async () => {}),
    onDemoSigned: () => {},
    onSession: undefined,
  };
}

/**
 * A store document exactly as a build with no `signerName` field ever wrote
 * it: the session carries the driver's typed name, but the `sign-inspection`
 * command row this build queued has no `signerName` KEY at all — not `null`,
 * absent — which is the shape `JSON.parse` hands back for a device that has
 * never run a build with the stamp.
 */
function seedPreUpgradeSignCommand(): void {
  nativeState.values[OFFLINE_STORE_KEY] = JSON.stringify({
    version: 2,
    sessions: {
      [SESSION_KEY]: {
        key: SESSION_KEY,
        loadId: 'load-pre',
        vehicleId: 'vehicle-1',
        phase: 'Pickup',
        token: 'token-1',
        inspectionId: 'inspection-1',
        signerName: 'Jane Shipper',
        signatures: { consignor: 'file:///c.png' },
        evidence: [],
        damages: [],
        updatedAt: '2026-08-01T12:00:00.000Z',
      },
    },
    commands: {
      [`${SESSION_KEY}:sign-inspection:session`]: {
        id: 'cmd-sign-1',
        sessionKey: SESSION_KEY,
        kind: 'sign-inspection',
        entityId: null,
        requestId: 'ios-sign-inspection-cmd-sign-1',
        status: 'queued',
        attempts: 0,
        nextAttemptAt: null,
        errorCode: null,
        error: null,
        resultId: null,
        createdAt: '2026-08-01T12:00:00.000Z',
        updatedAt: '2026-08-01T12:00:00.000Z',
        completedAt: null,
        // NO `signerName` key — the exact shape a pre-D-2026-0909-9 build wrote.
      },
    },
  });
}

beforeEach(() => {
  nativeState.values = {};
  vi.clearAllMocks();
  transport.signInspection.mockResolvedValue(undefined);
});

describe('a sign-inspection command hydrated from a pre-upgrade store', () => {
  it('declares no stamped name to the transport, and still carries the session name it falls back to', async () => {
    seedPreUpgradeSignCommand();

    await syncInspectionSession(SESSION_KEY, options());

    expect(transport.signInspection).toHaveBeenCalledTimes(1);
    const call = transport.signInspection.mock.calls[0]!;
    const sentSession = call[0] as DurableInspectionSession;
    const declaredSignerName = call[3] as string | null | undefined;

    // The command's own stamp: absent on disk, and hydration must produce
    // `null` (a real, testable value) rather than `undefined` leaking through
    // the `parsed as unknown as DurableStore` cast that hides the mismatch
    // from tsc entirely.
    expect(declaredSignerName).toBeNull();
    // The session `signInspection` falls back to when the declared name is
    // null (`transport.ts`, unit-tested directly in `transport-sign.test.ts`)
    // is the SAME session this run read off the hydrated store, and it still
    // carries the driver's name — the fact the fallback puts on the form.
    expect(sentSession.signerName).toBe('Jane Shipper');
  });
});
