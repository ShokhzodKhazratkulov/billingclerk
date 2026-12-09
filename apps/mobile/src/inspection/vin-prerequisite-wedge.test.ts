/**
 * The ship-blocker the Simulator matrix found, end to end, through the real
 * scheduler.
 *
 * MEASURED SHAPE. The workspace drew no VIN affordance, so the collapsed
 * journey signed every vehicle and closed out the stop while the load was still
 * `PickupArrived`. `confirm-pickup-inspection` needs `VinVerified`, so the
 * server refused 409 `invalid_state` with `actual: 'PickupArrived'` — BEHIND the
 * requirement, not ahead of it. The classifier treated every `invalid_state` as
 * terminal, so the command went `blocked` at attempt ONE. The store dump on the
 * device showed exactly this: sign-inspection done, stopAssertedAt set,
 * confirm-workflow blocked with attempts 1. The stop could never close, the
 * chain never fired, and the driver saw "Sync needs attention" forever with no
 * cure available anywhere in the app.
 *
 * This drives the REAL stores, the REAL classifier and the REAL sync loop. A
 * stub that returns a canned refusal would prove the branch compiles; it would
 * not prove that a command wedged in the shape the device actually produced can
 * be got moving again.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DriverWorkflowCommand } from '@billingclerk/shared/mobile/workflow-contract';
import { actorScopedKey, bindActorScope } from '@/lib/actor-scope';

// The durable stores are per-actor (src/lib/actor-scope.ts). A suite that
// touches one has to say which signed-in actor it runs as, and address the
// document by the SCOPED key the store actually writes.
const ACTOR_UNDER_TEST = { userId: 'user-under-test', orgId: 'org-under-test' };
bindActorScope(ACTOR_UNDER_TEST);
const OFFLINE_STORE_KEY = actorScopedKey('billingclerk.offline.store.v2', ACTOR_UNDER_TEST);

const state = vi.hoisted(() => ({ store: new Map<string, string>(), online: true }));

vi.mock('expo-sqlite/kv-store', () => ({
  default: {
    getItem: vi.fn(async (key: string) => state.store.get(key) ?? null),
    setItem: vi.fn(async (key: string, value: string) => {
      state.store.set(key, value);
    }),
    removeItem: vi.fn(async (key: string) => {
      state.store.delete(key);
    }),
  },
}));

vi.mock('expo-network', () => ({
  getNetworkStateAsync: vi.fn(async () => ({
    isConnected: state.online,
    isInternetReachable: state.online,
  })),
}));

vi.mock('expo-file-system', () => ({
  Paths: { document: { uri: 'file:///documents/' } },
  Directory: class {},
  File: class {
    get exists() {
      return true;
    }
  },
}));

vi.mock('@/lib/runtime-modes', () => ({
  mobileRuntimeModes: { cameraPreview: false, demoMode: true, phase5Qa: false },
}));

vi.mock('@/lib/api', () => ({
  apiRequest: vi.fn(),
  apiRequestWithDeadline: vi.fn(),
}));

vi.mock('@/lib/finance', () => ({
  reportCodCollected: vi.fn(),
  submitExpense: vi.fn(),
}));

// `sync.ts` reaches the transport layer, which reaches React Native's
// untranspiled Flow. Without these the suite reports "Unexpected token 'typeof'"
// and collects ZERO tests — a green-looking file that asserts nothing (C-35).
// Demo mode short-circuits every one of these before they are called; they are
// mocked so the MODULE GRAPH loads, not so the behaviour is faked.
vi.mock('./transport', () => ({
  deleteDamage: vi.fn(),
  mintInspectionToken: vi.fn(),
  saveInspectionFields: vi.fn(),
  signInspection: vi.fn(),
  submitStopFeedback: vi.fn(),
  uploadDamage: vi.fn(),
  uploadEvidence: vi.fn(),
}));

vi.mock('./qa', () => ({
  beforeInspectionQaCommand: vi.fn(async () => undefined),
  inspectionQaNetworkOffline: vi.fn(async () => false),
  shouldFailNextInspectionStoreWrite: vi.fn(async () => false),
}));

const { releaseConfirmsAwaitingPrerequisite, listSessionCommands } = await import(
  './repository'
);
const { syncInspectionSession } = await import('./sync');
const { readConfirmState, chainLandedConfirmations } = await import(
  '@/offline/driver-outbox-chain'
);
const { listDriverIntents } = await import('@/offline/driver-outbox');

const INSPECTION_KEY = OFFLINE_STORE_KEY;
const SESSION_KEY = 'load-1:vehicle-1:Pickup';

/**
 * The store as the device carried it: signed, stop asserted, confirm terminal.
 */
function seedWedgedStore(
  over: { status?: string; reason?: string | null; detail?: unknown } = {}
) {
  state.store.set(
    INSPECTION_KEY,
    JSON.stringify({
      version: 2,
      migrations: ['stop-assertion-backfill-v1'],
      sessions: {
        [SESSION_KEY]: {
          key: SESSION_KEY,
          loadId: 'load-1',
          vehicleId: 'vehicle-1',
          phase: 'Pickup',
          token: 'token-1',
          inspectionId: 'inspection-1',
          signerName: 'A Driver',
          odometer: null,
          conditions: [],
          comments: null,
          signatures: {},
          signatureLocation: null,
          evidence: [],
          damages: [],
          damageCount: 0,
          finishQueuedAt: '2026-08-16T10:00:00.000Z',
          signedAt: '2026-08-16T10:00:00.000Z',
          workflowConfirmedAt: null,
          completedAt: null,
          stopAssertedAt: '2026-08-16T10:00:00.000Z',
          conditionNoDamageAt: '2026-08-16T09:59:00.000Z',
          feedback: {
            answer: null,
            notes: null,
            dismissedAt: null,
            submittedAt: null,
          },
          updatedAt: '2026-08-16T10:00:00.000Z',
        },
      },
      commands: {
        [`${SESSION_KEY}:sign-inspection:session`]: command({
          id: 'command-sign',
          kind: 'sign-inspection',
          status: 'done',
        }),
        [`${SESSION_KEY}:confirm-workflow:session`]: command({
          id: 'command-confirm',
          kind: 'confirm-workflow',
          status: over.status ?? 'blocked',
          attempts: 1,
          errorCode: 'http_409',
          error: 'Complete the VinVerified step before continuing.',
          reason: over.reason === undefined ? 'invalid_state' : over.reason,
          detail:
            over.detail === undefined
              ? { actualState: 'PickupArrived', expectedState: 'VinVerified' }
              : over.detail,
        }),
      },
    })
  );
}

function command(over: Record<string, unknown>) {
  return {
    sessionKey: SESSION_KEY,
    entityId: null,
    requestId: `ios-${String(over.kind)}-1`,
    attempts: 0,
    nextAttemptAt: null,
    errorCode: null,
    error: null,
    blockedAuthenticationKey: null,
    reason: null,
    detail: null,
    refusalAttempts: 0,
    refusalResumedAt: null,
    supersededAt: null,
    resultId: null,
    createdAt: '2026-08-16T10:00:00.000Z',
    updatedAt: '2026-08-16T10:00:00.000Z',
    completedAt: null,
    ...over,
  };
}

async function confirmCommand() {
  const commands = await listSessionCommands(SESSION_KEY);
  const confirm = commands.find((entry) => entry.kind === 'confirm-workflow');
  if (!confirm) throw new Error('the fixture lost its confirm command');
  return confirm;
}

beforeEach(() => {
  state.store.clear();
  state.online = true;
});

describe('the wedge, exactly as measured', () => {
  it('really is terminal at attempt one — the premise', async () => {
    seedWedgedStore();
    const confirm = await confirmCommand();
    expect(confirm.status).toBe('blocked');
    expect(confirm.attempts).toBe(1);
    expect(confirm.nextAttemptAt).toBeNull();
  });

  it('stays wedged while the prerequisite has NOT landed', async () => {
    seedWedgedStore();
    // The load is still where it was. Nothing is owed to this command yet.
    expect(
      await releaseConfirmsAwaitingPrerequisite('load-1', 'PickupArrived')
    ).toBe(0);
    expect((await confirmCommand()).status).toBe('blocked');
  });

  it('is released the moment the load reaches what the refusal named', async () => {
    seedWedgedStore();
    expect(await releaseConfirmsAwaitingPrerequisite('load-1', 'VinVerified')).toBe(1);
    const confirm = await confirmCommand();
    expect(confirm.status).toBe('queued');
    // Due immediately — a future nextAttemptAt fails `isDue` and the command
    // would sit unselected until something else armed the timer.
    expect(confirm.nextAttemptAt).toBeNull();
    // The requestId is UNCHANGED, so the replay is one the server's ledger
    // still recognises rather than a second command it has never seen.
    expect(confirm.requestId).toBe('ios-confirm-workflow-1');
    expect(confirm.attempts).toBe(1);
  });

  it('releases a needs_attention confirm too, not only a blocked one', async () => {
    seedWedgedStore({ status: 'needs_attention' });
    expect(await releaseConfirmsAwaitingPrerequisite('load-1', 'VinVerified')).toBe(1);
  });

  it('is scoped to its own load', async () => {
    seedWedgedStore();
    expect(await releaseConfirmsAwaitingPrerequisite('load-2', 'VinVerified')).toBe(0);
    expect((await confirmCommand()).status).toBe('blocked');
  });

  it('refuses to revive a refusal from AHEAD, which no retry can fix', async () => {
    // The sibling-vehicle case the original exclusion was written for: another
    // confirm already advanced the load, so this one is genuinely finished.
    seedWedgedStore({
      detail: { actualState: 'InTransit', expectedState: 'VinVerified' },
    });
    expect(await releaseConfirmsAwaitingPrerequisite('load-1', 'InTransit')).toBe(0);
    expect((await confirmCommand()).status).toBe('blocked');
  });

  it('refuses to revive a refusal it cannot place', async () => {
    // FAILS CLOSED. A payload without a comparable pair must not be softened on
    // a guess.
    seedWedgedStore({ detail: { actualState: 'PickupArrived' } });
    expect(await releaseConfirmsAwaitingPrerequisite('load-1', 'VinVerified')).toBe(0);
    seedWedgedStore({ reason: 'inspection_missing' });
    expect(await releaseConfirmsAwaitingPrerequisite('load-1', 'VinVerified')).toBe(0);
  });

  it('does nothing without an observed state, and nothing on a cancelled load', async () => {
    seedWedgedStore();
    expect(await releaseConfirmsAwaitingPrerequisite('load-1', undefined)).toBe(0);
    expect(await releaseConfirmsAwaitingPrerequisite('load-1', 'Cancelled')).toBe(0);
    expect((await confirmCommand()).status).toBe('blocked');
  });

  it('is idempotent — a second pass releases nothing', async () => {
    seedWedgedStore();
    expect(await releaseConfirmsAwaitingPrerequisite('load-1', 'VinVerified')).toBe(1);
    expect(await releaseConfirmsAwaitingPrerequisite('load-1', 'VinVerified')).toBe(0);
  });
});

/**
 * THE END-TO-END PROOF, through the real sync loop.
 *
 * Land the VIN, then assert the wedged confirm actually goes out and the chain
 * fires the command the stop still owes — which is the whole journey the defect
 * made unreachable.
 */
describe('landing the VIN unwedges the stop and fires the chain', () => {
  it('sends the confirm and enqueues start-transit', async () => {
    seedWedgedStore();
    const sent: DriverWorkflowCommand[] = [];

    // The drain's order, with the observed state now VinVerified because
    // `validate-vin` has landed.
    expect(await releaseConfirmsAwaitingPrerequisite('load-1', 'VinVerified')).toBe(1);

    const summary = await syncInspectionSession(SESSION_KEY, {
      authenticationKey: 'session-1',
      isDemo: true,
      executeWorkflow: async (_loadId, command) => {
        sent.push(command);
      },
      onDemoSigned: () => {},
    });

    // The confirm reached the wire, under the demo engine, and settled.
    expect(sent).toEqual(['confirm-pickup-inspection']);
    expect(summary.blocked).toBe(0);
    expect((await confirmCommand()).status).toBe('done');

    // …and the chain now sees a landed confirmation and owes start-transit.
    const { landed } = await readConfirmState();
    expect(landed).toEqual([{ loadId: 'load-1', phase: 'Pickup' }]);
    expect(
      await chainLandedConfirmations(landed, () => 'PickupInspected', () => true)
    ).toBe(1);
    const intents = await listDriverIntents();
    expect(intents).toHaveLength(1);
    expect(intents[0].payload).toMatchObject({
      kind: 'workflow',
      value: { command: 'start-transit' },
    });
  });

  it('without the release, the confirm never leaves the queue', async () => {
    // The regression this test exists to catch: with the command still blocked,
    // `nextEligibleCommand` cannot select it and the pass sends nothing at all.
    seedWedgedStore();
    const sent: DriverWorkflowCommand[] = [];
    await syncInspectionSession(SESSION_KEY, {
      authenticationKey: 'session-1',
      isDemo: true,
      executeWorkflow: async (_loadId, command) => {
        sent.push(command);
      },
      onDemoSigned: () => {},
    });
    expect(sent).toEqual([]);
    expect((await confirmCommand()).status).toBe('blocked');
    const { landed } = await readConfirmState();
    expect(landed).toEqual([]);
  });
});
