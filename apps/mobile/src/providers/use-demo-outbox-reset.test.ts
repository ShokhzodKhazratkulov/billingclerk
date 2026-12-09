import { beforeEach, describe, expect, it, vi } from 'vitest';
import { bindActorScope } from '@/lib/actor-scope';
import type { MobileLoad } from '@/domain/types';

/**
 * THE DEMO COLD-START RESET, ACROSS EVERY DURABLE DRIVER STORE.
 *
 * Until 2026-09-08 this purged the driver outbox and nothing else, so the
 * inspection store — the one holding the SIGNATURES — survived a relaunch that
 * had already rewound the fixture state those signatures belonged to. The
 * result was a load nobody could move: a pending `confirm-*-inspection` drained
 * against a fixture with zero signatures (its `sign-inspection` sibling was a
 * `done` tombstone, so `onDemoSigned` never fired again), `inspection_missing`
 * forever, and the chained `complete` refused from behind. Smoke findings 15
 * and 20. Half a reset is not a reset.
 */
const ACTOR = { userId: 'demo-driver', orgId: 'demo-signal-lane' };
bindActorScope(ACTOR);

const state = vi.hoisted(() => ({ store: new Map<string, string>() }));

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

// `operations-outbox.ts` reaches the transport, which reaches expo-modules-core
// — unloadable under a plain node vitest. The purge never sends anything, so a
// stub is the honest boundary here.
vi.mock('@/lib/api', () => ({
  apiRequest: vi.fn(async () => {
    throw new Error('The demo purge must never touch the network.');
  }),
}));

vi.mock('expo-file-system', () => ({
  Paths: { document: { uri: 'document:///' } },
  Directory: class {},
  File: class {},
}));

// The inspection store's QA hook reaches `@/lib/runtime-modes`, which reaches
// React Native's untranspiled Flow. Without this the suite reports "Expected
// 'from', got 'typeOf'" and collects ZERO tests — a green-looking file that
// asserts nothing (C-35). Demo mode is FALSE here on purpose: every purge is
// handed its `isDemo` explicitly, so nothing in this suite may read it from a
// build flag.
vi.mock('@/lib/runtime-modes', () => ({
  mobileRuntimeModes: { cameraPreview: false, demoMode: false, phase5Qa: false },
}));

vi.mock('expo-network', () => ({
  getNetworkStateAsync: vi.fn(async () => ({
    isConnected: true,
    isInternetReachable: true,
  })),
}));

const { purgeDemoDurableStores } = await import('./use-demo-outbox-reset');
const { enqueueWorkflowIntent, listDriverIntents } = await import(
  '@/offline/driver-outbox'
);
const { mutateStore: mutateInspectionStore, readStore: readInspectionStore } =
  await import('@/inspection/store');
const { mutateStore: mutatePtiStore, readStore: readPtiStore } = await import(
  '@/pti/pti-store'
);
const { mutateTripOutbox, readTripOutbox } = await import(
  '@/offline/trip-outbox-store'
);
const { purgeDemoTripOutbox } = await import('@/offline/trip-outbox');
const { purgeDemoOperationsOutbox } = await import(
  '@/offline/operations-outbox'
);
const { purgeDemoInspectionStore } = await import('@/inspection/store');
const { purgeDemoPtiDrafts } = await import('@/pti/pti-store');
const { purgeDemoDriverOutbox } = await import('@/offline/driver-outbox');
const { demoWorkflowRefusal } = await import('@/domain/demo-workflow');
const { withDemoSignatureOverride } = await import('@/domain/demo-signatures');

const OPERATIONS_KEY = `billingclerk.operations-outbox.v2:${ACTOR.orgId}:${ACTOR.userId}`;

beforeEach(() => {
  state.store.clear();
});

/** One vehicle, arrived at delivery, nothing signed — the fixture BC-10482
 *  reads as on a cold launch. */
function fixtureLoad(): MobileLoad {
  return {
    id: 'load-001',
    vehicles: [{ id: 'vehicle-001', vehicleInfo: '2024 BMW X5' }],
    inspection: null,
    inspections: [],
    workflow: {
      state: 'DeliveryArrived',
      nextCommand: 'confirm-delivery-inspection',
      nextActionLabel: 'Confirm delivery inspection',
      completedSteps: 6,
      totalSteps: 8,
      vehicleId: 'vehicle-001',
    },
  } as unknown as MobileLoad;
}

/** A signed delivery session plus its already-queued confirm — exactly what
 *  the app leaves on disk when the tester closes it mid-stop. */
async function seedPriorDemoSession() {
  await mutateInspectionStore((store) => {
    store.sessions['load-001:Delivery:vehicle-001'] = {
      key: 'load-001:Delivery:vehicle-001',
      loadId: 'load-001',
      phase: 'Delivery',
      vehicleId: 'vehicle-001',
      signatureUri: 'file:///demo/signature.png',
      completedAt: '2026-09-08T11:00:00.000Z',
    } as never;
    store.commands['command-sign'] = {
      id: 'command-sign',
      sessionKey: 'load-001:Delivery:vehicle-001',
      kind: 'sign-inspection',
      status: 'done',
    } as never;
    store.commands['command-confirm'] = {
      id: 'command-confirm',
      sessionKey: 'load-001:Delivery:vehicle-001',
      kind: 'confirm-workflow',
      status: 'queued',
    } as never;
  });
  await enqueueWorkflowIntent({
    loadId: 'load-001',
    payload: {
      command: 'confirm-delivery-inspection',
      vin: null,
      vehicleId: 'vehicle-001',
      captureLocation: false,
      location: null,
    },
  });
}

describe('every purge refuses to run for a real session', () => {
  it('is a no-op when isDemo is false, whatever the caller passes', async () => {
    await seedPriorDemoSession();
    await mutatePtiStore((store) => {
      store.drafts['PreTrip'] = { key: 'PreTrip' } as never;
    });
    await mutateTripOutbox(ACTOR, (outbox) => {
      outbox.intents['intent-1'] = { id: 'intent-1' } as never;
    });
    state.store.set(
      OPERATIONS_KEY,
      JSON.stringify({ version: 1, messages: { 'r-1': { requestId: 'r-1' } } })
    );

    for (const purge of [
      purgeDemoDriverOutbox,
      purgeDemoInspectionStore,
      purgeDemoPtiDrafts,
      purgeDemoTripOutbox,
      purgeDemoOperationsOutbox,
    ]) {
      expect(await purge(false), purge.name).toBe(0);
    }
    await purgeDemoDurableStores(false);

    // Every document is untouched. A real driver's queued evidence is not
    // something a demo helper may ever delete.
    expect(await listDriverIntents()).toHaveLength(1);
    const inspection = await readInspectionStore();
    expect(Object.keys(inspection.sessions)).toHaveLength(1);
    expect(Object.keys(inspection.commands)).toHaveLength(2);
    expect(Object.keys((await readPtiStore()).drafts)).toHaveLength(1);
    expect(
      Object.keys((await readTripOutbox(ACTOR)).intents)
    ).toHaveLength(1);
    expect(state.store.get(OPERATIONS_KEY)).toContain('r-1');
  });
});

describe('a demo relaunch, scripted', () => {
  it('leaves nothing behind that can refuse the fixture it no longer matches', async () => {
    await seedPriorDemoSession();

    // BEFORE: this is the wedge. The confirm is still queued, its signature is
    // a `done` tombstone that will never re-fire `onDemoSigned`, and the
    // fixture the drain runs against has no signature at all.
    expect(demoWorkflowRefusal(fixtureLoad(), 'Delivery')?.reason).toBe(
      'inspection_missing'
    );
    expect(await listDriverIntents()).toHaveLength(1);

    // The remount: `demoLoadOverrides` is empty React state, and this is the
    // hook that makes the durable stores agree with it.
    await purgeDemoDurableStores(true);

    const inspection = await readInspectionStore();
    expect(inspection.sessions).toEqual({});
    expect(inspection.commands).toEqual({});
    expect(await listDriverIntents()).toEqual([]);
    // Nothing is left to drain, so nothing can be refused: the count of
    // refusals a fresh demo session can inherit is zero.
    expect(Object.keys(inspection.commands)).toHaveLength(0);
  });

  it('and the same journey re-walked from the baseline advances the load', async () => {
    await seedPriorDemoSession();
    await purgeDemoDurableStores(true);

    // The tester signs again — `inspection/sync.ts`'s demo branch calls
    // `onDemoSigned`, which is this. The refusal clears, which is the whole
    // point: a demo that cannot clear its own refusal reports the refusal path
    // as a dead end.
    const overrides = withDemoSignatureOverride({}, fixtureLoad(), {
      loadId: 'load-001',
      vehicleId: 'vehicle-001',
      phase: 'Delivery',
      at: '2026-09-08T12:00:00.000Z',
    });
    const signed = { ...fixtureLoad(), ...overrides['load-001'] } as MobileLoad;
    expect(demoWorkflowRefusal(signed, 'Delivery')).toBeNull();
  });
});
