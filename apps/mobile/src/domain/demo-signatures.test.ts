import { describe, expect, it } from 'vitest';
import { withDemoSignature } from './demo-signatures';
import { isVehicleSigned, vehiclesAwaitingInspection } from './vehicle-progress';
import type { MobileInspectionSummary, MobileLoad } from './types';

function row(
  vehicleId: string | null,
  overrides: Partial<MobileInspectionSummary> = {}
): MobileInspectionSummary {
  return {
    id: `inspection-${vehicleId ?? 'legacy'}`,
    status: 'InProgress',
    vehicleId,
    pickupSignedAt: null,
    deliverySignedAt: null,
    ...overrides,
  };
}

describe('demo signatures', () => {
  const at = '2026-08-14T12:00:00.000Z';

  it('appends a signed row for a vehicle that had none', () => {
    const rows = withDemoSignature([], {
      loadId: 'load-1',
      vehicleId: 'vehicle-1',
      phase: 'Pickup',
      at,
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      vehicleId: 'vehicle-1',
      pickupSignedAt: at,
      deliverySignedAt: null,
    });
  });

  it('signs the matching row in place and leaves siblings alone', () => {
    const rows = withDemoSignature([row('vehicle-1'), row('vehicle-2')], {
      loadId: 'load-1',
      vehicleId: 'vehicle-2',
      phase: 'Delivery',
      at,
    });
    expect(rows).toHaveLength(2);
    expect(rows.find((r) => r.vehicleId === 'vehicle-1')?.deliverySignedAt).toBeNull();
    expect(rows.find((r) => r.vehicleId === 'vehicle-2')?.deliverySignedAt).toBe(at);
  });

  it('keeps a pickup signature when the delivery is signed later', () => {
    const first = withDemoSignature([], {
      loadId: 'load-1',
      vehicleId: 'vehicle-1',
      phase: 'Pickup',
      at,
    });
    const second = withDemoSignature(first, {
      loadId: 'load-1',
      vehicleId: 'vehicle-1',
      phase: 'Delivery',
      at: '2026-08-14T18:00:00.000Z',
    });
    expect(second).toHaveLength(1);
    expect(second[0].pickupSignedAt).toBe(at);
    expect(second[0].deliverySignedAt).toBe('2026-08-14T18:00:00.000Z');
  });

  it('actually clears the gate demo mode enforces', () => {
    // The point of the whole module. Without the row, the demo refuses the
    // advance forever and the refusal path is unwalkable in the Simulator.
    const load = {
      id: 'load-1',
      vehicles: [
        { id: 'vehicle-1', exception: null },
        { id: 'vehicle-2', exception: null },
      ],
      inspections: [],
    } as unknown as MobileLoad;

    expect(vehiclesAwaitingInspection(load, 'Pickup')).toHaveLength(2);

    const afterFirst = {
      ...load,
      inspections: withDemoSignature(load.inspections ?? [], {
        loadId: 'load-1',
        vehicleId: 'vehicle-1',
        phase: 'Pickup',
        at,
      }),
    };
    expect(isVehicleSigned(afterFirst, 'vehicle-1', 'Pickup')).toBe(true);
    expect(vehiclesAwaitingInspection(afterFirst, 'Pickup')).toHaveLength(1);

    const afterSecond = {
      ...afterFirst,
      inspections: withDemoSignature(afterFirst.inspections ?? [], {
        loadId: 'load-1',
        vehicleId: 'vehicle-2',
        phase: 'Pickup',
        at,
      }),
    };
    expect(vehiclesAwaitingInspection(afterSecond, 'Pickup')).toHaveLength(0);
  });
});
