/**
 * The demo engine's decisions.
 *
 * This module's own header says it was split out of `app-provider.tsx` so it
 * could be tested, and until now it had no tests at all — while being the ONLY
 * engine the owner-contract Simulator matrix can drive. That matrix runs once,
 * after every driver phase is complete, which is the most expensive possible
 * place to discover that demo disagrees with production.
 */
import { describe, expect, it } from 'vitest';
import {
  demoGatedPhase,
  demoWorkflowPatch,
  demoWorkflowRefusal,
  runDemoWorkflow,
} from './demo-workflow';
import { ApiRequestError } from '@/lib/api-error';
import { withDemoSignatureOverride } from './demo-signatures';
import type { MobileLoad, MobileVehicle } from './types';

function load(over: Partial<MobileLoad> = {}): MobileLoad {
  return {
    id: 'load-1',
    loadNumber: 'BC-1',
    status: 'Pending',
    origin: 'Manheim, PA',
    destination: 'Columbus, OH',
    originAddress: null,
    destinationAddress: null,
    originContact: null,
    destinationContact: null,
    originLat: null,
    originLng: null,
    destLat: null,
    destLng: null,
    pickupDate: null,
    deliveryDate: null,
    promisedDeliveryDate: null,
    vehicleInfo: null,
    vehicleColor: null,
    vehicleType: null,
    vin: null,
    vinLast6: null,
    vehicles: [],
    customerName: 'Keystone',
    pickupNotes: null,
    deliveryNotes: null,
    specialInstructions: null,
    delayReason: null,
    driver: null,
    isCod: false,
    driverPayCents: null,
    codAmountCents: null,
    grossRateCents: null,
    invoiceStatus: null,
    dueDate: null,
    paidAmountCents: null,
    inspection: null,
    workflow: {
      state: 'VinVerified',
      nextCommand: 'confirm-pickup-inspection',
      nextActionLabel: 'Confirm pickup inspection',
      completedSteps: 3,
      totalSteps: 8,
      vehicleId: null,
    },
    ...over,
  } as MobileLoad;
}

describe('demoGatedPhase', () => {
  it('gates each confirm on its own phase', () => {
    expect(demoGatedPhase('confirm-pickup-inspection')).toBe('Pickup');
    expect(demoGatedPhase('confirm-delivery-inspection')).toBe('Delivery');
  });

  it('gates nothing else', () => {
    // A gate that caught `acknowledge` would refuse a driver at the very first
    // tap on a load with unsigned vehicles, which is every load.
    for (const command of [
      'acknowledge',
      'arrive-pickup',
      'validate-vin',
      'start-transit',
      'arrive-delivery',
      'complete',
    ] as const) {
      expect(demoGatedPhase(command)).toBeNull();
    }
  });
});

describe('demoWorkflowPatch', () => {
  it('signs the pickup without moving the load', () => {
    // The composite cases that were here are gone with the composite. A confirm
    // signs; `start-transit` moves. One command, one destination.
    expect(demoWorkflowPatch(load(), 'confirm-pickup-inspection', '2026-08-15T10:00:00Z'))
      .toMatchObject({
        inspection: expect.objectContaining({
          status: 'PickupSigned',
          pickupSignedAt: '2026-08-15T10:00:00Z',
        }),
      });
    expect(
      demoWorkflowPatch(load(), 'confirm-pickup-inspection', 'now').status
    ).toBeUndefined();
  });

  it('keeps the earlier signature when the delivery is signed', () => {
    const patch = demoWorkflowPatch(
      load({ inspection: { id: 'i1', status: 'PickupSigned', pickupSignedAt: 'p', deliverySignedAt: null } }),
      'confirm-delivery-inspection',
      '2026-08-15T18:00:00Z'
    );
    expect(patch).toMatchObject({
      inspection: expect.objectContaining({
        status: 'Completed',
        // The earlier signature SURVIVES. Overwriting it would erase the
        // pickup record when the load is delivered.
        pickupSignedAt: 'p',
        deliverySignedAt: '2026-08-15T18:00:00Z',
      }),
    });
  });

  it('moves the load only on the command that owns the move', () => {
    expect(demoWorkflowPatch(load(), 'complete', 'now')).toMatchObject({
      status: 'Delivered',
      deliveryDate: 'now',
    });
  });

  it('writes no inspection for a command that signs nothing', () => {
    expect(demoWorkflowPatch(load(), 'arrive-pickup', 'now')).toEqual({});
    expect(demoWorkflowPatch(load(), 'start-transit', 'now')).toEqual({
      status: 'InTransit',
    });
  });
});

describe('demoWorkflowRefusal', () => {
  it('refuses a pickup while a vehicle still owes evidence', () => {
    const refusal = demoWorkflowRefusal(
      load({
        vehicles: [
          { id: 'v1', vehicleInfo: null, rawVin: null, vehicleColor: null, vinLast6: null },
          { id: 'v2', vehicleInfo: null, rawVin: null, vehicleColor: null, vinLast6: null },
        ],
      }),
      'Pickup'
    );
    // Machine-readable reason, not a bare Error: `classifySyncFailure` softens a
    // refusal only when it can NAME it, so a plain Error would classify as
    // unreachable network and the needs_attention path would stay unwalkable.
    expect(refusal).toMatchObject({ status: 409, reason: 'inspection_missing' });
  });

  it('does not refuse a load with nothing owed', () => {
    expect(demoWorkflowRefusal(load(), 'Pickup')).toBeNull();
  });

  it('M-35: pluralizes "vehicle" AND "needs" together, never one without the other', () => {
    const oneOwed = demoWorkflowRefusal(
      load({
        vehicles: [
          { id: 'v1', vehicleInfo: null, rawVin: null, vehicleColor: null, vinLast6: null },
        ],
      }),
      'Pickup'
    );
    expect(oneOwed?.message).toBe(
      '1 vehicle still needs evidence before this load can advance.'
    );
    const twoOwed = demoWorkflowRefusal(
      load({
        vehicles: [
          { id: 'v1', vehicleInfo: null, rawVin: null, vehicleColor: null, vinLast6: null },
          { id: 'v2', vehicleInfo: null, rawVin: null, vehicleColor: null, vinLast6: null },
        ],
      }),
      'Pickup'
    );
    expect(twoOwed?.message).toBe(
      '2 vehicles still need evidence before this load can advance.'
    );
  });
});

/**
 * The demo ENGINE, now that it is out of `app-provider.tsx` and reachable.
 *
 * It lived inside a `.tsx` provider, which `apps/mobile`'s node-only vitest
 * cannot render — so the one engine the owner-contract Simulator matrix drives
 * had no unit coverage at all, and its refusal SHAPES went unasserted. The
 * shapes are the part that matters: the client softens a refusal only when it
 * can NAME it.
 */
describe('runDemoWorkflow', () => {
  const NOW = '2026-08-16T12:00:00.000Z';

  function vehicle(id: string): MobileVehicle {
    return {
      id,
      vehicleInfo: `Vehicle ${id}`,
      rawVin: null,
      vehicleColor: null,
      vinLast6: null,
    } as MobileVehicle;
  }

  function at(state: string, over: Partial<MobileLoad> = {}) {
    return load({
      workflow: {
        state,
        nextCommand: null,
        nextActionLabel: null,
        completedSteps: 0,
        totalSteps: 8,
        vehicleId: null,
      },
      ...over,
    } as Partial<MobileLoad>);
  }

  it('advances the load one transition and returns the new view', () => {
    const patch = runDemoWorkflow(at('Assigned'), 'acknowledge', undefined, NOW);
    expect(patch.workflow?.state).toBe('Acknowledged');
  });

  it('refuses an out-of-order command as a NAMED 409 carrying actualState', () => {
    // A bare Error here classifies as `network_unreachable`, which leaves the
    // needs_attention path — the one with an explicit Try again — unreachable
    // in the only engine the Simulator matrix can drive.
    let thrown: unknown;
    try {
      runDemoWorkflow(at('Assigned'), 'complete', undefined, NOW);
    } catch (cause) {
      thrown = cause;
    }
    expect(thrown).toBeInstanceOf(ApiRequestError);
    const error = thrown as ApiRequestError;
    expect(error.status).toBe(409);
    expect(error.reason).toBe('invalid_state');
    expect(error.body).toMatchObject({
      actualState: 'Assigned',
      expectedState: 'DeliveryInspected',
    });
  });

  it('refuses a mismatched VIN as a NAMED 422', () => {
    let thrown: unknown;
    try {
      runDemoWorkflow(
        at('PickupArrived', { vin: '1HGCM82633A004352' }),
        'validate-vin',
        { vin: 'NOPE' },
        NOW
      );
    } catch (cause) {
      thrown = cause;
    }
    expect(thrown).toBeInstanceOf(ApiRequestError);
    expect((thrown as ApiRequestError).reason).toBe('vin_mismatch');
  });

  it('accepts the assigned VIN however the driver spaced it', () => {
    const patch = runDemoWorkflow(
      at('PickupArrived', { vin: '1HGCM82633A004352' }),
      'validate-vin',
      { vin: '1hg cm82633-a004352' },
      NOW
    );
    expect(patch.workflow?.state).toBe('VinVerified');
  });

  it('still raises the evidence gate the server raises', () => {
    // The refusal `demoWorkflowRefusal` owns, reached THROUGH the engine —
    // which is the path the app actually takes.
    let thrown: unknown;
    try {
      runDemoWorkflow(
        at('VinVerified', { vehicles: [vehicle('a'), vehicle('b')] }),
        'confirm-pickup-inspection',
        undefined,
        NOW
      );
    } catch (cause) {
      thrown = cause;
    }
    expect(thrown).toBeInstanceOf(ApiRequestError);
    expect((thrown as ApiRequestError).reason).toBe('inspection_missing');
  });
});


/**
 * THE DELIVERY JOURNEY, END TO END, WITH NO RELAUNCH.
 *
 * The 2026-09-08 smoke run walked a whole delivery — 8/8 photos, condition,
 * consignee signature, feedback, closeout, "Complete delivery" — and Today
 * came back saying "A vehicle on this load still needs its inspection" with the
 * route queue reverted to "Complete delivery inspection" (finding 15). The
 * report could not say whether the engine itself refuses a correctly signed
 * delivery or whether only the RELAUNCH path was broken. This is that
 * measurement, driven through the exact three calls the demo drain makes:
 * `onDemoSigned` (inspection/sync.ts's demo branch), then the queued
 * `confirm-delivery-inspection`, then the chained `complete`.
 */
describe('a demo delivery, signed and completed in one session', () => {
  const vehicle = (id: string): MobileVehicle =>
    ({ id, vehicleInfo: '2024 BMW X5', rawVin: null, vehicleColor: null, vinLast6: null }) as MobileVehicle;

  const delivered = () =>
    load({
      vehicles: [vehicle('vehicle-1')],
      inspection: {
        id: 'inspection-1',
        status: 'PickupSigned',
        pickupSignedAt: '2026-09-08T09:00:00.000Z',
        deliverySignedAt: null,
      },
      workflow: {
        state: 'DeliveryArrived',
        nextCommand: 'confirm-delivery-inspection',
        nextActionLabel: 'Confirm delivery inspection',
        completedSteps: 6,
        totalSteps: 8,
        vehicleId: 'vehicle-1',
      },
    });

  it('refuses BEFORE the signature is recorded — the gate is real', () => {
    expect(demoWorkflowRefusal(delivered(), 'Delivery')?.body).toMatchObject({
      reason: 'inspection_missing',
    });
  });

  it('stops refusing the moment the signature is recorded', () => {
    // Exactly what `inspection/sync.ts`'s demo branch does on `sign-inspection`.
    const overrides = withDemoSignatureOverride({}, delivered(), {
      loadId: 'load-1',
      vehicleId: 'vehicle-1',
      phase: 'Delivery',
      at: '2026-09-08T11:00:00.000Z',
    });
    const signed = { ...delivered(), ...overrides['load-1'] } as MobileLoad;
    expect(demoWorkflowRefusal(signed, 'Delivery')).toBeNull();
  });

  it('advances the load all the way to Delivered', () => {
    const overrides = withDemoSignatureOverride({}, delivered(), {
      loadId: 'load-1',
      vehicleId: 'vehicle-1',
      phase: 'Delivery',
      at: '2026-09-08T11:00:00.000Z',
    });
    const signed = { ...delivered(), ...overrides['load-1'] } as MobileLoad;

    const confirmed = {
      ...signed,
      ...runDemoWorkflow(signed, 'confirm-delivery-inspection', undefined, '2026-09-08T11:01:00.000Z'),
    } as MobileLoad;
    expect(confirmed.workflow.state).toBe('DeliveryInspected');

    const completed = {
      ...confirmed,
      ...runDemoWorkflow(confirmed, 'complete', undefined, '2026-09-08T11:02:00.000Z'),
    } as MobileLoad;
    // The two facts Today reads: the workflow state, and the status the row
    // and the route queue draw from.
    expect(completed.workflow.state).toBe('Completed');
    expect(completed.status).toBe('Delivered');
    // And nothing on the finished load is still owed.
    expect(demoWorkflowRefusal(completed, 'Delivery')).toBeNull();
  });
});

/**
 * THE SAME JOURNEY AFTER A RELAUNCH, which is where it actually broke.
 *
 * The durable inspection store survives the process; `demoLoadOverrides` does
 * not. So a pending `confirm-delivery-inspection` drains on the NEXT launch
 * against a fixture load with zero signatures — its `sign-inspection` sibling
 * is a `done` tombstone, so nothing re-records one — and the refusal can never
 * clear. This asserts the shape of the wedge; `use-demo-outbox-reset.test.ts`
 * asserts the purge that removes its precondition.
 */
describe('the relaunch wedge this package removes', () => {
  it('refuses forever when a queued confirm outlives the signature that satisfied it', () => {
    const afterRelaunch = load({
      vehicles: [
        { id: 'vehicle-1', vehicleInfo: 'X5', rawVin: null, vehicleColor: null, vinLast6: null } as MobileVehicle,
      ],
      // The FIXTURE state: overrides are empty on a fresh mount, so the
      // signature the tester drew last session is simply not here.
      inspection: null,
      workflow: {
        state: 'DeliveryArrived',
        nextCommand: 'confirm-delivery-inspection',
        nextActionLabel: 'Confirm delivery inspection',
        completedSteps: 6,
        totalSteps: 8,
        vehicleId: 'vehicle-1',
      },
    });
    expect(() =>
      runDemoWorkflow(afterRelaunch, 'confirm-delivery-inspection', undefined, 'now')
    ).toThrowError(ApiRequestError);
    expect(demoWorkflowRefusal(afterRelaunch, 'Delivery')?.body).toMatchObject({
      reason: 'inspection_missing',
    });
  });

  it('refuses the CHAINED complete from behind, which is the wedge the driver sees', () => {
    const stalled = load({
      vehicles: [],
      workflow: {
        state: 'DeliveryArrived',
        nextCommand: 'confirm-delivery-inspection',
        nextActionLabel: 'Confirm delivery inspection',
        completedSteps: 6,
        totalSteps: 8,
        vehicleId: null,
      },
    });
    let thrown: unknown;
    try {
      runDemoWorkflow(stalled, 'complete', undefined, 'now');
    } catch (cause) {
      thrown = cause;
    }
    expect(thrown).toBeInstanceOf(ApiRequestError);
    // BEHIND, not ahead: `DeliveryArrived` is short of `DeliveryInspected`.
    // This payload is what `refusalCopyFor` reads to refuse the "moved on
    // another device" sentence (C-44).
    expect((thrown as ApiRequestError).body).toMatchObject({
      reason: 'invalid_state',
      actualState: 'DeliveryArrived',
      expectedState: 'DeliveryInspected',
    });
  });
});
