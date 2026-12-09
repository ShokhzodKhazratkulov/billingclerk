/**
 * A REFUSED VIN IS NOT A SYNC FAILURE.
 *
 * Measured on prod 2026-09-09 (load cmtufilty0001428o70niuk9o, driver Maruf):
 * `POST /api/mobile/v1/loads/<id>/workflow` answered 422 twice for
 * `validate-vin`, and for that command the route's only 422s are `vin_missing`
 * and `vin_mismatch` (`src/app/api/mobile/v1/loads/[id]/workflow/route.ts`).
 * The sheet refuses to submit a VIN `normalizeVin` rejects, so the server saw a
 * canonical 17-character VIN that was not the assigned one: `vin_mismatch`.
 *
 * What that did to this queue is the whole subject of this suite. The refusal
 * is not in `CLEARING_REFUSAL_REASONS`, so it landed `blocked` with
 * `nextAttemptAt: null` — a status `claimIntent` refuses for the life of the
 * install, that nothing in the app retires, that every later command on the
 * load waits behind, and that four surfaces render as "needs attention" with a
 * Sync button that cannot help (C-72).
 *
 * The driver-side reading is worse than the queue-side one, and test 4 is the
 * one that explains "I can't even pass VIN validation": re-typing the VIN goes
 * through `enqueueWorkflowIntent` → `ensureIntent`, which FINDS the refused row
 * and re-arms it — with its ORIGINAL payload. The corrected VIN was discarded
 * on the floor and the wrong one re-sent, forever.
 *
 * Driven through `syncDriverOutbox` with a real refusal thrown by the injected
 * executor, because that is the route the defect actually takes: classification,
 * settlement, eligibility and the store all have to agree, and asserting the
 * classifier alone would have passed on the shipped build.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiRequestError } from '@/lib/api-error';
import type { DriverWorkflowCommand } from '@billingclerk/shared/mobile/workflow-contract';
import { actorScopedKey, bindActorScope } from '@/lib/actor-scope';

const ACTOR_UNDER_TEST = { userId: 'vin-user', orgId: 'vin-org' };
bindActorScope(ACTOR_UNDER_TEST);
const DRIVER_OUTBOX_KEY = actorScopedKey(
  'billingclerk.driver.outbox.v1',
  ACTOR_UNDER_TEST
);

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

vi.mock('@/lib/api', () => ({
  apiRequest: vi.fn(),
  apiRequestWithDeadline: vi.fn(),
}));

vi.mock('@/lib/finance', () => ({
  reportCodCollected: vi.fn(),
  submitExpense: vi.fn(),
}));

const { syncDriverOutbox } = await import('./driver-outbox-sync');
const {
  driverOutboxLoadSummaries,
  enqueueWorkflowIntent,
  loadDriverIntents,
} = await import('./driver-outbox');
const { effectiveStopAction, effectiveWorkflowState, isLiveIntent, nextEligibleIntent } =
  await import('./driver-outbox-contract');
const { classifySyncFailure } = await import('@/inspection/sync-contract');
const { retiredVinRefusal, vinRefusalNotice } = await import(
  './driver-input-refusal'
);
const { retireStrandedInputRefusals } = await import('./driver-outbox-retirement');

const LOAD = 'load-vin';
const ASSIGNED = 'vehicle-1';

/** Byte-for-byte the body the route sends for a mismatched VIN. */
function vinMismatch(): ApiRequestError {
  return new ApiRequestError(
    422,
    'The scanned VIN does not match the assigned vehicle.',
    { error: 'The scanned VIN does not match the assigned vehicle.', reason: 'vin_mismatch' }
  );
}

function queueVin(vin: string, vehicleId: string = ASSIGNED) {
  return enqueueWorkflowIntent({
    loadId: LOAD,
    payload: {
      command: 'validate-vin',
      vin,
      vehicleId,
      captureLocation: false,
      location: null,
    },
  });
}

function queueCommand(command: DriverWorkflowCommand) {
  return enqueueWorkflowIntent({
    loadId: LOAD,
    payload: {
      command,
      vin: null,
      vehicleId: null,
      captureLocation: false,
      location: null,
    },
  });
}

function harness(
  behaviour: (command: DriverWorkflowCommand) => void,
  overrides: Record<string, unknown> = {}
) {
  const sent: {
    command: DriverWorkflowCommand;
    vin: unknown;
    vehicleId: unknown;
  }[] = [];
  return {
    sent,
    options: {
      authenticationKey: 'session-1',
      isDemo: false,
      executeWorkflow: async (
        _loadId: string,
        command: DriverWorkflowCommand,
        options?: Record<string, unknown>
      ) => {
        sent.push({ command, vin: options?.vin, vehicleId: options?.vehicleId });
        behaviour(command);
      },
      gates: {
        pendingPickupConfirmLoadIds: new Set<string>(),
        pendingDeliveryConfirmLoadIds: new Set<string>(),
      },
      observedState: () => undefined,
      observedVehicleId: () => null,
      ...overrides,
    } as Parameters<typeof syncDriverOutbox>[0],
  };
}

const refuseVin = (command: DriverWorkflowCommand) => {
  if (command === 'validate-vin') throw vinMismatch();
};

beforeEach(() => {
  state.store.clear();
  state.store.delete(DRIVER_OUTBOX_KEY);
  state.online = true;
});

describe('a VIN the server refuses is retired, never blocked', () => {
  it('retires the validate-vin command instead of blocking it', async () => {
    await queueVin('1HGCM82633A004352');
    await syncDriverOutbox(harness(refuseVin).options);

    const intents = await loadDriverIntents(LOAD);
    expect(intents).toHaveLength(1);
    expect(intents[0]?.supersededAt).not.toBeNull();
    expect(intents[0]?.reason).toBe('vin_mismatch');
  });

  it('leaves the load with nothing blocked and nothing pending', async () => {
    await queueVin('1HGCM82633A004352');
    await syncDriverOutbox(harness(refuseVin).options);

    const summaries = await driverOutboxLoadSummaries();
    expect(summaries[LOAD]).toBeUndefined();
  });

  it('re-opens the VIN gate: no attention state, and the stop asks again', async () => {
    await queueVin('1HGCM82633A004352');
    await syncDriverOutbox(harness(refuseVin).options);

    const intents = await loadDriverIntents(LOAD);
    // The gate is `vinRequired`, which reads the EFFECTIVE state; the server
    // never left `PickupArrived`, so the sheet must open on the next tap.
    expect(effectiveWorkflowState('PickupArrived', intents)).toBe('PickupArrived');
    // And nothing anywhere may render this as a refusal the driver must chase.
    expect(effectiveStopAction('PickupArrived', intents).kind).not.toBe('attention');
  });

  it('sends the CORRECTED VIN when the driver types it again', async () => {
    await queueVin('1HGCM82633A004352');
    const first = harness(refuseVin);
    await syncDriverOutbox(first.options);

    await queueVin('5YJ3E1EA7KF317777');
    const second = harness(() => undefined);
    await syncDriverOutbox(second.options);

    expect(second.sent).toHaveLength(1);
    expect(second.sent[0]?.vin).toBe('5YJ3E1EA7KF317777');
  });

  it('mints a FRESH requestId for the corrected VIN', async () => {
    await queueVin('1HGCM82633A004352');
    await syncDriverOutbox(harness(refuseVin).options);
    const before = (await loadDriverIntents(LOAD))[0];

    await queueVin('5YJ3E1EA7KF317777');
    const after = (await loadDriverIntents(LOAD)).find(
      (intent) => intent.supersededAt === null
    );

    expect(after).toBeDefined();
    expect(after?.requestId).not.toBe(before?.requestId);
  });

  it('frees a command the driver queued behind the refused VIN, in the SAME pass', async () => {
    await queueVin('1HGCM82633A004352');
    // The workspace let the driver past the gate on the effective state, so a
    // command AFTER `validate-vin` on the chain is genuinely reachable.
    await queueCommand('start-transit');
    const run = harness(refuseVin);
    await syncDriverOutbox(run.options);

    // The chain barrier (`intentEligible`) holds a later command behind an
    // earlier one that is not `done`, and `blocked` never becomes `done`.
    expect(run.sent.map((entry) => entry.command)).toEqual([
      'validate-vin',
      'start-transit',
    ]);
    const intents = await loadDriverIntents(LOAD);
    expect(nextEligibleIntent(intents, run.options.gates, new Date())).toBeNull();
  });

  it('stops refusing sign-out, because it is no longer unsent work', async () => {
    await queueVin('1HGCM82633A004352');
    await syncDriverOutbox(harness(refuseVin).options);

    // `readWorkspaceSwitchBacklog` counts this queue with `isLiveIntent`, so a
    // blocked VIN told the driver to "Sync or resolve 1 saved item before
    // signing out" at the end of a shift, with nothing they could do to it.
    expect((await loadDriverIntents(LOAD)).filter(isLiveIntent)).toEqual([]);
  });

  it('carries the refusal to the driver as a sentence about the VIN', async () => {
    await queueVin('1HGCM82633A004352');
    await syncDriverOutbox(harness(refuseVin).options);

    const refusal = retiredVinRefusal(await loadDriverIntents(LOAD));
    expect(refusal?.reason).toBe('vin_mismatch');
  });
});

/**
 * THE SAME DEAD END, ONE STATUS CODE SIDEWAYS (D-2026-0909-8).
 *
 * `validate-vin` produces THREE refusals on the server, not two: a two-car load
 * whose named vehicle dispatch has since dropped answers 409
 * `vehicle_selection_required`. That reason is not in
 * `CLEARING_REFUSAL_REASONS` and is not `invalid_state`, so before this wave it
 * landed `blocked` with no `nextAttemptAt` — the identical permanent block the
 * rest of this suite removes — and re-picking the other chip re-armed the same
 * rejected payload, because `ensureIntent` finds the refused row.
 *
 * Driven through the real drain for the same reason the mismatch is: the
 * classifier alone would have passed on the shipped build.
 */
describe('a vehicle the office withdrew is retired, never blocked', () => {
  const OTHER = 'vehicle-2';

  function vehicleWithdrawn(): ApiRequestError {
    return new ApiRequestError(409, 'Select which vehicle VIN you are validating.', {
      error: 'Select which vehicle VIN you are validating.',
      reason: 'vehicle_selection_required',
    });
  }

  const refuseVehicle = (command: DriverWorkflowCommand) => {
    if (command === 'validate-vin') throw vehicleWithdrawn();
  };

  it('retires the command and leaves the load with nothing pending', async () => {
    await queueVin('1HGCM82633A004352');
    await syncDriverOutbox(harness(refuseVehicle).options);

    const intents = await loadDriverIntents(LOAD);
    expect(intents[0]?.supersededAt).not.toBeNull();
    expect(intents[0]?.reason).toBe('vehicle_selection_required');
    expect((await driverOutboxLoadSummaries())[LOAD]).toBeUndefined();
  });

  it('frees the command queued behind it, in the SAME pass', async () => {
    await queueVin('1HGCM82633A004352');
    await queueCommand('start-transit');
    const run = harness(refuseVehicle);
    await syncDriverOutbox(run.options);

    expect(run.sent.map((entry) => entry.command)).toEqual([
      'validate-vin',
      'start-transit',
    ]);
  });

  it('tells the driver to pick the other car, not to retype the VIN', async () => {
    await queueVin('1HGCM82633A004352');
    await syncDriverOutbox(harness(refuseVehicle).options);

    const notice = vinRefusalNotice(
      await loadDriverIntents(LOAD),
      [
        { id: ASSIGNED, vinLast6: '000001' },
        { id: OTHER, vinLast6: 'AAAAAA' },
      ],
      null
    );
    expect(notice).toBe(
      'The office no longer has that vehicle assigned to this load. Pick the other vehicle, or call dispatch.'
    );
  });

  it('sends a FRESH command for the car the driver picks next', async () => {
    await queueVin('1HGCM82633A004352');
    await syncDriverOutbox(harness(refuseVehicle).options);
    const refused = (await loadDriverIntents(LOAD))[0];

    // The re-pick. Without the retirement this dedupes onto the refused row and
    // re-sends the vehicle the server just rejected, under its own requestId.
    await queueVin('5YJ3E1EA7KF317777', OTHER);
    const second = harness(() => undefined);
    await syncDriverOutbox(second.options);

    expect(second.sent).toEqual([
      {
        command: 'validate-vin',
        vin: '5YJ3E1EA7KF317777',
        vehicleId: OTHER,
      },
    ]);
    const live = (await loadDriverIntents(LOAD)).find(
      (intent) => intent.supersededAt === null
    );
    expect(live?.requestId).not.toBe(refused?.requestId);
  });

  it('the launch sweep retires one an older build stranded on a 409', async () => {
    // The old sweep matched `http_422` alone, so this row stayed blocked and
    // went on holding every later command on the load behind it.
    await queueVin('1HGCM82633A004352');
    await syncDriverOutbox(harness(refuseVehicle).options);
    const raw = state.store.get(DRIVER_OUTBOX_KEY) as string;
    state.store.set(
      DRIVER_OUTBOX_KEY,
      raw.replaceAll(/"supersededAt":"[^"]*"/g, '"supersededAt":null')
    );
    await queueCommand('start-transit');

    expect(await retireStrandedInputRefusals()).toBe(1);

    const run = harness(() => undefined);
    await syncDriverOutbox(run.options);
    expect(run.sent.map((entry) => entry.command)).toEqual(['start-transit']);
  });
});

/**
 * WHAT HAPPENS TO THE WORK THE DRIVER DID BEHIND THE GATE.
 *
 * The workspace let them past on the EFFECTIVE state, so by the time the
 * refusal arrives they may have inspected, signed and closed out the stop —
 * which queues `confirm-pickup-inspection` on the inspection queue and, once
 * that lands, chains `start-transit` here. None of that work is discarded: it
 * is refused with `invalid_state` from BEHIND its requirement (the load is
 * still `PickupArrived`, the command needed `VinVerified`), which C-44's
 * direction rule already keeps alive on the retry curve. The moment the
 * corrected VIN lands, the same command succeeds.
 *
 * Asserted here rather than assumed, because "the existing logic covers it" is
 * a hypothesis until a test types the exact payload the server sends.
 */
describe('the work queued behind the gate heals itself', () => {
  it('the pickup confirmation is BEHIND its requirement, so it retries rather than dying', () => {
    const decision = classifySyncFailure(
      new ApiRequestError(409, 'Complete the VinVerified step before continuing.', {
        error: 'Complete the VinVerified step before continuing.',
        reason: 'invalid_state',
        actualState: 'PickupArrived',
        expectedState: 'VinVerified',
      }),
      1,
      new Date('2026-09-09T21:41:39.000Z'),
      0
    );
    expect(decision.status).toBe('needs_attention');
    expect(decision.nextAttemptAt).not.toBeNull();
  });

  it('a command sent behind the retired VIN keeps its retry, not a block', async () => {
    await queueVin('1HGCM82633A004352');
    await queueCommand('start-transit');
    await syncDriverOutbox(
      harness((command) => {
        if (command === 'validate-vin') throw vinMismatch();
        if (command === 'start-transit') {
          throw new ApiRequestError(409, 'Complete the PickupInspected step first.', {
            error: 'Complete the PickupInspected step first.',
            reason: 'invalid_state',
            actualState: 'PickupArrived',
            expectedState: 'PickupInspected',
          });
        }
      }).options
    );

    const transit = (await loadDriverIntents(LOAD)).find(
      (intent) =>
        intent.payload.kind === 'workflow' &&
        intent.payload.value.command === 'start-transit'
    );
    expect(transit?.status).toBe('needs_attention');
    expect(transit?.nextAttemptAt).not.toBeNull();
  });
});

/**
 * A blocked row that names no reason is a dead end the driver cannot read.
 *
 * Measured before the fix, on exactly the prod refusal: the load summary came
 * back `{ pending: 1, blocked: 1, reason: null, reasonError: null }`, and
 * `nextStopSyncLine` therefore printed the bare "Needs attention" while the
 * load panel printed "1 sync command cannot be sent". Both are true and
 * neither says what happened. The reason was on the row the whole time; only
 * `needs_attention` was allowed to carry it up.
 */
describe('a blocked row carries its reason to the surfaces', () => {
  it('reports the refusal reason for a blocked command, not only a count', async () => {
    await queueVin('1HGCM82633A004352');
    await syncDriverOutbox(
      harness((command) => {
        if (command === 'validate-vin') {
          throw new ApiRequestError(403, 'This load is not assigned to you.', {
            error: 'This load is not assigned to you.',
            reason: 'assignment_changed',
          });
        }
      }).options
    );

    const summary = (await driverOutboxLoadSummaries())[LOAD];
    expect(summary?.blocked).toBe(1);
    expect(summary?.reason).toBe('assignment_changed');
    expect(summary?.reasonError).toBe('This load is not assigned to you.');
  });
});

/**
 * THE UPGRADE PATH, and it is the reason this fix reaches the owner at all.
 *
 * A phone already running the build that blocked is holding a `validate-vin`
 * row that is `blocked`, `vin_mismatch` and NOT superseded. The new refusal
 * path never runs for it — `claimIntent` refuses a blocked row, so the command
 * can never be sent and never be refused again — and the chain barrier goes on
 * holding every later command behind it. Only a sweep can end it.
 */
describe('an install upgrading from the build that blocked', () => {
  async function strand(): Promise<void> {
    await queueVin('1HGCM82633A004352');
    await syncDriverOutbox(
      harness((command) => {
        if (command === 'validate-vin') throw vinMismatch();
      }).options
    );
    // Undo the retirement, reproducing exactly what the OLD build wrote.
    const raw = state.store.get(DRIVER_OUTBOX_KEY) as string;
    state.store.set(DRIVER_OUTBOX_KEY, raw.replaceAll(/"supersededAt":"[^"]*"/g, '"supersededAt":null'));
  }

  it('the stranded row is unreachable by the drain, so nothing else can retire it', async () => {
    await strand();
    await queueCommand('start-transit');
    const run = harness(() => undefined);
    await syncDriverOutbox(run.options);
    // Nothing sent: the VIN cannot be claimed and `start-transit` waits behind
    // it. This is the owner's phone, on the build in the field right now.
    expect(run.sent).toEqual([]);
  });

  it('the launch sweep retires it and the queue moves again', async () => {
    await strand();
    await queueCommand('start-transit');

    expect(await retireStrandedInputRefusals()).toBe(1);

    const run = harness(() => undefined);
    await syncDriverOutbox(run.options);
    expect(run.sent.map((entry) => entry.command)).toEqual(['start-transit']);
    expect(retiredVinRefusal(await loadDriverIntents(LOAD))?.reason).toBe(
      'vin_mismatch'
    );
  });

  it('the sweep is idempotent: a second run retires nothing', async () => {
    await strand();
    expect(await retireStrandedInputRefusals()).toBe(1);
    expect(await retireStrandedInputRefusals()).toBe(0);
  });

  it('the sweep refuses a VIN reason that did not arrive on a 422', async () => {
    // The rule is STATUS AND NAME, not name alone. A row carrying a VIN reason
    // under any other status is a server this build does not understand, and
    // retiring on a refusal we cannot place is how a command that should have
    // been revived is thrown away instead. `authentication_required` is the
    // real one to protect: those rows are revived by the 401 sweep.
    await strand();
    const raw = state.store.get(DRIVER_OUTBOX_KEY) as string;
    state.store.set(
      DRIVER_OUTBOX_KEY,
      raw.replaceAll('"errorCode":"http_422"', '"errorCode":"authentication_required"')
    );

    expect(await retireStrandedInputRefusals()).toBe(0);
  });

  it('the sweep leaves a blocked row that is NOT an input refusal alone', async () => {
    await queueCommand('complete');
    await syncDriverOutbox(
      harness((command) => {
        if (command === 'complete') {
          throw new ApiRequestError(403, 'This load is not assigned to you.', {
            error: 'This load is not assigned to you.',
            reason: 'assignment_changed',
          });
        }
      }).options
    );

    expect(await retireStrandedInputRefusals()).toBe(0);
    expect((await loadDriverIntents(LOAD))[0]?.supersededAt).toBeNull();
  });
});

describe('what the retirement must NOT change', () => {
  it('a transport failure still leaves the VIN command queued and retryable', async () => {
    await queueVin('1HGCM82633A004352');
    await syncDriverOutbox(
      harness((command) => {
        if (command === 'validate-vin') throw new TypeError('Network request failed');
      }).options
    );

    const intents = await loadDriverIntents(LOAD);
    expect(intents[0]?.status).toBe('retryable');
    expect(intents[0]?.supersededAt).toBeNull();
  });

  it('a 422 this build cannot name stays blocked', async () => {
    await queueVin('1HGCM82633A004352');
    await syncDriverOutbox(
      harness((command) => {
        if (command === 'validate-vin') {
          throw new ApiRequestError(422, 'Request failed (422)', { error: 'nope' });
        }
      }).options
    );

    const intents = await loadDriverIntents(LOAD);
    expect(intents[0]?.status).toBe('blocked');
    expect(intents[0]?.supersededAt).toBeNull();
  });

  it('a 422 on a command that is NOT validate-vin stays blocked', async () => {
    await queueCommand('complete');
    await syncDriverOutbox(
      harness((command) => {
        if (command === 'complete') {
          throw new ApiRequestError(422, 'Cash on delivery is unresolved.', {
            error: 'Cash on delivery is unresolved.',
            reason: 'vin_mismatch',
          });
        }
      }).options
    );

    const intents = await loadDriverIntents(LOAD);
    expect(intents[0]?.status).toBe('blocked');
    expect(intents[0]?.supersededAt).toBeNull();
  });
});
