import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type {
  MobileInspectionSummary,
  MobileLoad,
  MobileLoadException,
  MobileVehicle,
  MobileVehicleException,
} from '@/domain/types';
import {
  REQUIRED_PHOTO_COUNT,
  STOP_WORKSPACE_COPY,
  stopBlockers,
  stopVehicleEntry,
  stopVehicleState,
  stopWorkspaceModel,
} from './stop-workspace-contract';

function vehicle(
  id: string,
  overrides: Partial<MobileVehicle> = {}
): MobileVehicle {
  return {
    id,
    vehicleInfo: `2019 Ford F-150`,
    rawVin: null,
    vehicleColor: 'White',
    vinLast6: id.toUpperCase().padStart(6, '0').slice(-6),
    ...overrides,
  };
}

function exception(
  vehicleId: string | null,
  overrides: Partial<MobileVehicleException> = {}
): MobileVehicleException {
  return {
    id: `exc-${vehicleId ?? 'load'}`,
    vehicleId,
    code: 'VehicleMissing',
    status: 'Open',
    summary: 'Not at this facility',
    reportedAt: '2026-08-14T11:00:00.000Z',
    waivedAt: null,
    waiveReason: null,
    ...overrides,
  };
}

function signed(
  vehicleId: string | null,
  phase: 'Pickup' | 'Delivery'
): MobileInspectionSummary {
  return {
    id: `insp-${vehicleId ?? 'legacy'}`,
    status: 'Active',
    vehicleId,
    pickupSignedAt: phase === 'Pickup' ? '2026-08-14T12:00:00.000Z' : null,
    deliverySignedAt: phase === 'Delivery' ? '2026-08-14T12:00:00.000Z' : null,
  };
}

function load(overrides: Partial<MobileLoad> = {}): MobileLoad {
  return {
    id: 'load-1',
    origin: 'Manheim Newburgh',
    destination: 'Richmond, VA',
    originAddress: null,
    destinationAddress: null,
    originContact: null,
    destinationContact: null,
    originLat: null,
    originLng: null,
    destLat: null,
    destLng: null,
    pickupDate: '2026-08-15T00:00:00.000Z',
    deliveryDate: null,
    promisedDeliveryDate: null,
    pickupNotes: null,
    deliveryNotes: null,
    vehicleInfo: null,
    vinLast6: null,
    vehicles: [],
    inspections: [],
    inspection: null,
    loadExceptions: [],
    workflow: { state: 'VinVerified' },
    ...overrides,
  } as unknown as MobileLoad;
}

function model(
  overrides: Partial<MobileLoad>,
  locallyAccounted: string[] = [],
  markCounts: [string, number][] = [],
  photoCounts: [string, number][] = []
) {
  return stopWorkspaceModel({
    load: load(overrides),
    phase: 'Pickup',
    locallyAccounted: new Set(locallyAccounted),
    markCounts: new Map(markCounts),
    photoCounts: new Map(photoCounts),
    deviceName: 'iPhone',
  });
}

describe('the strip and the footer read the server and this device separately', () => {
  it('holds the closeout shut while a vehicle is neither signed nor released', () => {
    const result = model({
      vehicles: [vehicle('v1'), vehicle('v2'), vehicle('v3')],
      inspections: [signed('v1', 'Pickup'), signed('v2', 'Pickup')],
    });
    expect(result.accountability.confirmed).toBe(2);
    expect(result.accountability.total).toBe(3);
    expect(result.closeout?.enabled).toBe(false);
    expect(result.closeout?.reason).toBe(STOP_WORKSPACE_COPY.closeoutBlocked(1));
  });

  it('opens the closeout on evidence this device holds and the server has not seen', () => {
    // The garage case, and the one that decides whether a driver can physically
    // finish a stop. Reading `load.inspections` alone leaves the footer
    // permanently disabled underground with nine signed cars in the outbox.
    const result = model(
      { vehicles: [vehicle('v1'), vehicle('v2'), vehicle('v3')], inspections: [] },
      ['v1', 'v2', 'v3']
    );
    expect(result.accountability.confirmed).toBe(0);
    expect(result.accountability.locallyAccounted).toBe(3);
    expect(result.closeout?.enabled).toBe(true);
    expect(result.rows.map((row) => row.state)).toEqual([
      'onDevice',
      'onDevice',
      'onDevice',
    ]);
  });

  it('never folds a device-held car into the confirmed wording', () => {
    const result = model(
      { vehicles: [vehicle('v1'), vehicle('v2')], inspections: [signed('v1', 'Pickup')] },
      ['v2']
    );
    expect(result.rows[0].stateLabel).toBe(STOP_WORKSPACE_COPY.confirmed);
    expect(result.rows[1].stateLabel).toBe(STOP_WORKSPACE_COPY.onDevice);
    expect(result.rows[1].stateLabel).not.toBe(STOP_WORKSPACE_COPY.confirmed);
  });

  it('counts a released vehicle apart from an inspected one and still opens the footer', () => {
    const result = model({
      vehicles: [
        vehicle('v1'),
        vehicle('v2'),
        vehicle('v3', {
          exception: exception('v3', {
            status: 'Waived',
            waivedAt: '2026-08-14T12:30:00.000Z',
            waiveReason: 'Auction releases it next run',
          }),
        }),
      ],
      inspections: [signed('v1', 'Pickup'), signed('v2', 'Pickup')],
    });
    expect(result.accountability.confirmed).toBe(2);
    expect(result.accountability.waived).toBe(1);
    expect(result.closeout?.enabled).toBe(true);
    expect(result.rows[2].stateLabel).toBe(STOP_WORKSPACE_COPY.released);
    expect(result.rows[2].stateLabel).not.toBe(STOP_WORKSPACE_COPY.confirmed);
  });
});

describe('rows', () => {
  it('renders in manifest order and numbers every row from its own position', () => {
    const result = model({
      vehicles: [vehicle('v1'), vehicle('v2'), vehicle('v3')],
    });
    expect(result.rows.map((row) => row.vehicleId)).toEqual(['v1', 'v2', 'v3']);
    expect(result.rows.map((row) => row.position)).toEqual([1, 2, 3]);
  });

  it('leaves every row tappable while the stop is live, in any order', () => {
    const result = model({
      vehicles: [vehicle('v1'), vehicle('v2')],
      inspections: [signed('v1', 'Pickup')],
    });
    expect(result.rows.every((row) => row.actionable)).toBe(true);
  });

  it('carries each vehicle its own mark count, not the load total', () => {
    const result = model(
      { vehicles: [vehicle('v1'), vehicle('v2')] },
      [],
      [
        ['v1', 3],
        ['v2', 0],
      ]
    );
    expect(result.rows.map((row) => row.markCount)).toEqual([3, 0]);
  });

  it('reports a car the driver escalated as reported, never as released', () => {
    // Only the office can release the gate. Drawing a driver's own report as a
    // waiver promises an exit the server will refuse.
    const result = model({
      vehicles: [vehicle('v1', { exception: exception('v1') })],
    });
    expect(result.rows[0].state).toBe('reported');
    expect(result.rows[0].stateLabel).toBe(STOP_WORKSPACE_COPY.reported);
    expect(result.rows[0].detail).toBe('Not at this facility');
  });

  it('lets evidence outrank a stale report once the car turns up', () => {
    const load1 = load({
      vehicles: [vehicle('v1', { exception: exception('v1') })],
    });
    expect(
      stopVehicleState(load1, load1.vehicles[0], 'Pickup', new Set(['v1']))
    ).toBe('onDevice');
  });
});

describe('the primary action', () => {
  it('opens the first car on an untouched stop', () => {
    const result = model({ vehicles: [vehicle('v1'), vehicle('v2')] });
    expect(result.primaryAction).toEqual({
      kind: 'start',
      label: STOP_WORKSPACE_COPY.startFirst,
      vehicleId: 'v1',
    });
  });

  it('names the position of the car that is actually owed', () => {
    const result = model({
      vehicles: [vehicle('v1'), vehicle('v2'), vehicle('v3')],
      inspections: [signed('v1', 'Pickup'), signed('v2', 'Pickup')],
    });
    expect(result.primaryAction).toEqual({
      kind: 'continue',
      label: STOP_WORKSPACE_COPY.continueAt(3, 3),
      vehicleId: 'v3',
    });
  });

  it('falls silent once nothing is owed, leaving the closeout as the one action', () => {
    const result = model({
      vehicles: [vehicle('v1')],
      inspections: [signed('v1', 'Pickup')],
    });
    expect(result.primaryAction).toEqual({ kind: 'none' });
    expect(result.closeout?.enabled).toBe(true);
  });
});

describe('a finished load', () => {
  it('renders a read-only summary rather than an empty screen', () => {
    const result = model({
      vehicles: [vehicle('v1')],
      inspections: [signed('v1', 'Pickup')],
      workflow: { state: 'Completed' } as MobileLoad['workflow'],
    });
    expect(result.terminal).toBe(true);
    expect(result.closeout).toBeNull();
    expect(result.primaryAction).toEqual({ kind: 'none' });
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0].actionable).toBe(false);
  });

  it('treats a cancelled load the same way', () => {
    const result = model({
      vehicles: [vehicle('v1')],
      workflow: { state: 'Cancelled' } as MobileLoad['workflow'],
    });
    expect(result.terminal).toBe(true);
    expect(result.closeout).toBeNull();
  });
});

describe('the VIN', () => {
  it('is owed once per load, from the one state the server transitions it', () => {
    expect(
      model({ workflow: { state: 'PickupArrived' } as MobileLoad['workflow'] })
        .vinRequired
    ).toBe(true);
  });

  it('is not redrawn per vehicle once the load has moved past it', () => {
    expect(
      model({ workflow: { state: 'VinVerified' } as MobileLoad['workflow'] })
        .vinRequired
    ).toBe(false);
  });
});

describe('blockers', () => {
  it('carries the load-level exception A6 rescued as well as the vehicle ones', () => {
    const loadException: MobileLoadException = {
      id: 'lx-1',
      code: 'FacilityClosed',
      status: 'Open',
      summary: 'Gate closed until Monday',
      reportedAt: '2026-08-14T11:00:00.000Z',
      waivedAt: null,
      waiveReason: null,
    };
    const result = stopBlockers(
      load({ vehicles: [vehicle('v1', { exception: exception('v1') })] }),
      [loadException]
    );
    expect(result.map((item) => item.id)).toEqual(['lx-1', 'exc-v1']);
    expect(result[0].detail).toBe('Gate closed until Monday');
  });

  it('drops an exception the office already released', () => {
    const result = stopBlockers(
      load({
        vehicles: [
          vehicle('v1', {
            exception: exception('v1', {
              waivedAt: '2026-08-14T12:30:00.000Z',
            }),
          }),
        ],
      }),
      []
    );
    expect(result).toEqual([]);
  });
});

describe('the legacy single-VIN manifest', () => {
  it('still gets one row and one honest state', () => {
    const result = model(
      { vehicles: [], inspections: [], vinLast6: '123456' },
      ['load-1'],
      [['load-1', 2]]
    );
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0].vehicleId).toBeNull();
    // The legacy manifest has no vehicleInfo, so the car has no name to lead
    // with and the row falls back to the neutral noun. The VIN fragment is
    // meta beneath it, ellipsis and all — never the headline.
    expect(result.rows[0].title).toBe(STOP_WORKSPACE_COPY.unknownVehicle);
    expect(result.rows[0].vinLine).toBe('VIN …123456');
    expect(result.rows[0].state).toBe('onDevice');
    expect(result.rows[0].markCount).toBe(2);
    expect(result.closeout?.enabled).toBe(true);
  });

  it('reads confirmed off the load-level inspection row', () => {
    const result = model({
      vehicles: [],
      inspections: [signed(null, 'Pickup')],
    });
    expect(result.rows[0].state).toBe('confirmed');
  });
});

/**
 * PHOTO COVERAGE — the row line, and the fact the tap routes on.
 *
 * The device defect this closes: `stopVehicleEntry` was `isDevice ? 'camera' :
 * 'inspection'`, so on a physical iPhone EVERY row tap opened guided capture and
 * `inspection-screen.tsx` — the only surface with the thumbnails, the coverage
 * grid, odometer/conditions, and the signature/Finish path — was unreachable.
 * The photos saved correctly the whole time. The driver could not see them and
 * could not finish the car.
 */
describe('photo coverage on the row', () => {
  it('reports what this device holds, out of the required checklist', () => {
    const result = model(
      { vehicles: [vehicle('v1'), vehicle('v2')] },
      [],
      [],
      [
        ['v1', 5],
        ['v2', 0],
      ]
    );
    expect(result.rows.map((row) => row.photoCount)).toEqual([5, 0]);
    expect(result.rows.every((row) => row.photoTotal === REQUIRED_PHOTO_COUNT)).toBe(
      true
    );
    expect(result.rows[0].photoLabel).toBe(
      STOP_WORKSPACE_COPY.photos(5, REQUIRED_PHOTO_COUNT)
    );
    expect(result.rows[0].photosComplete).toBe(false);
  });

  it('says nothing at all about a car nothing has been shot for', () => {
    // A "0 of 8 photos" line on every untouched car is noise on a nine-car
    // manifest, and the row already says "Not inspected yet".
    const result = model({ vehicles: [vehicle('v1')] });
    expect(result.rows[0].photoLabel).toBeNull();
    expect(result.rows[0].photoCount).toBe(0);
  });

  it('calls a car complete only at the full required set', () => {
    const short = model({ vehicles: [vehicle('v1')] }, [], [], [
      ['v1', REQUIRED_PHOTO_COUNT - 1],
    ]);
    expect(short.rows[0].photosComplete).toBe(false);
    const full = model({ vehicles: [vehicle('v1')] }, [], [], [
      ['v1', REQUIRED_PHOTO_COUNT],
    ]);
    expect(full.rows[0].photosComplete).toBe(true);
  });

  it('never prints more photos than the checklist has', () => {
    // A session stored before a checklist change can out-count the current
    // list; "9 of 8 photos" is a claim about a checklist that does not exist.
    const result = model({ vehicles: [vehicle('v1')] }, [], [], [
      ['v1', REQUIRED_PHOTO_COUNT + 4],
    ]);
    expect(result.rows[0].photoCount).toBe(REQUIRED_PHOTO_COUNT);
    expect(result.rows[0].photoLabel).toBe(
      STOP_WORKSPACE_COPY.photos(REQUIRED_PHOTO_COUNT, REQUIRED_PHOTO_COUNT)
    );
  });

  it('reaches the legacy single-VIN row under the LOAD id', () => {
    // Its session has no vehicle id, so `photoCoverageByVehicle` keys it on the
    // load — the same fallback the marks and the local accounting already use.
    // Skipping it would send the one car this manifest has back to the camera
    // forever.
    const result = model({ vehicles: [], vinLast6: '123456' }, [], [], [
      ['load-1', REQUIRED_PHOTO_COUNT],
    ]);
    expect(result.rows[0].vehicleId).toBeNull();
    expect(result.rows[0].photosComplete).toBe(true);
  });
});

describe('vehicle entry', () => {
  it('keeps the Simulator on the fallback whatever the coverage', () => {
    // The Simulator has no camera; landing it on the inspection screen is what
    // keeps the Photos path — and therefore the owner-contract matrix —
    // reachable at all. This arm is unchanged by the coverage fix.
    expect(stopVehicleEntry(false, false)).toBe('inspection');
    expect(stopVehicleEntry(false, true)).toBe('inspection');
  });

  it('sends a real iPhone into the camera while photos are still owed', () => {
    expect(stopVehicleEntry(true, false)).toBe('camera');
  });

  it('sends a real iPhone to REVIEW once the checklist is covered', () => {
    // The device bug, stated as an assertion. `true` here used to be `camera`
    // unconditionally, which is why a driver on an iPhone could reach neither
    // their own photos nor Finish.
    expect(stopVehicleEntry(true, true)).toBe('inspection');
  });

  it('is what the workspace actually routes on', () => {
    // The pair the screen composes: a covered row and an uncovered one on the
    // same manifest go to different places on the same device.
    const result = model({ vehicles: [vehicle('v1'), vehicle('v2')] }, [], [], [
      ['v1', REQUIRED_PHOTO_COUNT],
      ['v2', 3],
    ]);
    expect(
      result.rows.map((row) => stopVehicleEntry(true, row.photosComplete))
    ).toEqual(['inspection', 'camera']);
  });
});

/**
 * `vinRequired` shipped COMPUTED AND UNREAD.
 *
 * It was asserted by this very file and consumed by nothing: the workspace drew
 * no VIN affordance, `openVehicle` went straight to the wizard, and the only
 * `validate-vin` dispatcher lived on a screen `stop-redirect` makes unreachable
 * in this state. A green test over an unwired field reads as coverage and is its
 * opposite — the stop was then signed and closed out from `PickupArrived` and
 * the confirm was refused for a step the driver had no way to perform. So these
 * assert the WIRING, not only the value.
 */
describe('vinRequired reads the EFFECTIVE state', () => {
  const at = (state: string, effectiveState?: string) =>
    stopWorkspaceModel({
      load: load({ workflow: { state } as MobileLoad['workflow'] }),
      phase: 'Pickup',
      locallyAccounted: new Set(),
      markCounts: new Map(),
      photoCounts: new Map(),
      deviceName: 'iPhone',
      ...(effectiveState
        ? { effectiveState: effectiveState as MobileLoad['workflow']['state'] }
        : {}),
    }).vinRequired;

  it('is not asked for twice while the capture is still queued', () => {
    // The capture is durable and resolves on the WRITE. Reading the server's
    // state alone would re-open the sheet on the very next vehicle tap.
    expect(at('PickupArrived', 'VinVerified')).toBe(false);
  });

  it('stays owed while the queued VIN is refused, so the driver can re-enter', () => {
    // `effectiveWorkflowState` does not advance on a needs_attention intent, so
    // the caller hands back the server state and the gate holds.
    expect(at('PickupArrived', 'PickupArrived')).toBe(true);
  });

  it('defaults to the server state when there is no queue', () => {
    expect(at('PickupArrived')).toBe(true);
    expect(at('VinVerified')).toBe(false);
  });
});

/**
 * The guard for the defect CLASS: a field computed for a UI that was never
 * built. Reads code with comments stripped, so it cannot pass by matching its
 * own explanation.
 */
describe('vinRequired has a real consumer', () => {
  // The screen AND the gate component its sheet lives in. The gate was lifted
  // out at the 600-line ceiling; reading only the screen would leave this guard
  // asserting a `VinCaptureSheet` that had moved one file over.
  const screen = [
    readFileSync(
      fileURLToPath(new URL('./stop-workspace-screen.tsx', import.meta.url)),
      'utf8'
    ),
    readFileSync(
      fileURLToPath(new URL('../components/stop-vin-gate.tsx', import.meta.url)),
      'utf8'
    ),
  ]
    .join('\n')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/.*$/gm, '');

  it('is read by the workspace screen, not only by this test file', () => {
    expect(screen).toContain('model.vinRequired');
  });

  it('opens the owner-ruled capture sheet through the durable outbox', () => {
    expect(screen).toContain('VinCaptureSheet');
    expect(screen).toMatch(/queueWorkflow\(\s*load\.id,\s*'validate-vin'/);
  });

  it('gates vehicle ENTRY on it, and RETURNS rather than falling through', () => {
    // Inside `openVehicle`, or a driver reaches the wizard with the VIN still
    // owed and the stop wedges exactly as it did on the device.
    //
    // The early return is asserted, not just the mention. A first version of
    // this guard passed against `if (model.vinRequired && false)` — it proved
    // the field was NAMED after `openVehicle`, which is the same nothing the
    // unread field proved. This pins the branch that actually holds the driver.
    const open = screen.indexOf('const openVehicle');
    expect(open).toBeGreaterThan(-1);
    const body = screen.slice(open, screen.indexOf('};', open));
    expect(body).toMatch(
      /if \(model\.vinRequired\)\s*\{\s*setVinPendingRow\(row\);\s*return;\s*\}/
    );
    // …and before the two routes into the wizard it exists to precede.
    expect(body.indexOf('model.vinRequired')).toBeLessThan(body.indexOf('router.push'));
  });

  it('THIS GUARD PROVES A TREE PROPERTY ONLY', () => {
    // Stated in the suite rather than only in a comment, because the defect it
    // guards was itself a green assertion over something nothing consumed. The
    // behavioural proof is `vin-prerequisite-wedge.test.ts`, which drives the
    // real stores and the real sync loop; a Simulator tap is what proves the
    // sheet actually appears.
    expect(screen).toContain('VinCaptureSheet');
  });
});
