import { describe, expect, it } from 'vitest';
import type {
  MobileInspectionSummary,
  MobileLoad,
  MobileVehicle,
} from '@/domain/types';
import {
  REQUIRED_PHOTO_COUNT,
  STOP_WORKSPACE_COPY,
  stopWorkspaceModel,
} from './stop-workspace-contract';

/**
 * What one manifest ROW says, and what the header wears above it.
 *
 * Split out of `stop-workspace-contract.test.ts` at the 600-line ceiling
 * (AGENTS.md: split, never bump). The fixtures below are the minimum these
 * assertions need — a vehicle, a signed inspection row, a load — deliberately
 * not a copy of that suite's full set. The gate/accountability behaviour it
 * owns stays there; this file owns presentation of a car (D1-1, D1-3, D1-5).
 */
function vehicle(
  id: string,
  overrides: Partial<MobileVehicle> = {}
): MobileVehicle {
  return {
    id,
    vehicleInfo: '2019 Ford F-150',
    rawVin: null,
    vehicleColor: 'White',
    vinLast6: id.toUpperCase().padStart(6, '0').slice(-6),
    ...overrides,
  };
}

function signed(vehicleId: string): MobileInspectionSummary {
  return {
    id: `insp-${vehicleId}`,
    status: 'Active',
    vehicleId,
    pickupSignedAt: '2026-08-14T12:00:00.000Z',
    deliverySignedAt: null,
  };
}

function load(overrides: Partial<MobileLoad> = {}): MobileLoad {
  return {
    id: 'load-1',
    origin: 'Manheim Newburgh',
    destination: 'Richmond, VA',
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
  photoCounts: [string, number][] = []
) {
  return stopWorkspaceModel({
    load: load(overrides),
    phase: 'Pickup',
    locallyAccounted: new Set(locallyAccounted),
    markCounts: new Map(),
    photoCounts: new Map(photoCounts),
    deviceName: 'iPhone',
  });
}

describe('the row leads with the car, not with six characters of its VIN (D1-5)', () => {
  const bmw = () =>
    vehicle('v1', {
      vehicleInfo: '2024 BMW X5',
      vehicleColor: 'Alpine White',
      vinLast6: 'R10482',
    });

  it('titles the row with year/make/model and colour', () => {
    const result = model({ vehicles: [bmw()] });
    expect(result.rows[0].title).toBe('2024 BMW X5 · Alpine White');
  });

  it('draws the VIN as the fragment it is, with the ellipsis', () => {
    const result = model({ vehicles: [bmw()] });
    expect(result.rows[0].vinLine).toBe('VIN …R10482');
    // The whole point: never a bare `VIN R10482`, which reads as a complete
    // seventeen-character VIN and is six of them.
    expect(result.rows[0].vinLine).not.toBe('VIN R10482');
    expect(result.rows[0].title).not.toMatch(/^VIN /);
  });

  it('spaces the digits for VoiceOver, the way load detail already does', () => {
    const result = model({ vehicles: [bmw()] });
    expect(result.rows[0].vinAccessibilityLabel).toBe('VIN ending R 1 0 4 8 2');
  });

  it('falls back to the neutral noun rather than promoting the identifier', () => {
    const result = model({
      vehicles: [
        vehicle('v1', { vehicleInfo: null, vehicleColor: null, vinLast6: 'R10482' }),
      ],
    });
    expect(result.rows[0].title).toBe(STOP_WORKSPACE_COPY.unknownVehicle);
    expect(result.rows[0].vinLine).toBe('VIN …R10482');
  });

  it('says nothing about a VIN it does not have', () => {
    const result = model({
      vehicles: [vehicle('v1', { vinLast6: null })],
    });
    expect(result.rows[0].vinLine).toBeNull();
    expect(result.rows[0].vinAccessibilityLabel).toBeNull();
  });
});

describe('the screen says the sync state once (D1-1) and badges only a real one (D1-3)', () => {
  it('states the two authorities as two clauses of one sentence', () => {
    const result = model(
      { vehicles: [vehicle('v1')], inspections: [] },
      ['v1']
    );
    expect(result.accountabilityLine).toBe(
      '0 of 1 confirmed by the office · 1 saved on this iPhone'
    );
    // Never summed into a single claim the app cannot support.
    expect(result.accountabilityLine).not.toContain('1 of 1');
  });

  it('drops the clause entirely when this device is holding nothing', () => {
    const result = model({ vehicles: [vehicle('v1')] });
    expect(result.accountabilityLine).toBe('0 of 1 confirmed by the office');
  });

  it('keeps a released vehicle in its own clause', () => {
    const result = model({
      vehicles: [
        vehicle('v1'),
        vehicle('v2', {
          exception: {
            id: 'exc-v2',
            vehicleId: 'v2',
            code: 'VehicleMissing',
            status: 'Waived',
            summary: 'Not at this facility',
            reportedAt: '2026-08-14T11:00:00.000Z',
            waivedAt: '2026-08-14T12:30:00.000Z',
            waiveReason: 'Auction releases it next run',
          },
        }),
      ],
      inspections: [signed('v1')],
    });
    expect(result.accountabilityLine).toBe(
      '1 of 2 confirmed by the office · 1 released by dispatch'
    );
  });

  it('wears no badge on an ordinary open stop, and "Done" on a finished one', () => {
    // "Open" on every open stop names no exception (spec §0) — it was the
    // header decorating the fact that the driver was standing on the screen.
    expect(model({ vehicles: [vehicle('v1')] }).headerBadge).toBeNull();
    expect(
      model({
        vehicles: [vehicle('v1')],
        workflow: { state: 'Completed' } as MobileLoad['workflow'],
      })
        .headerBadge
    ).toBe(STOP_WORKSPACE_COPY.doneBadge);
  });

  it('states one state WORD per row, with no device noun hanging off it', () => {
    const result = model({ vehicles: [vehicle('v1')], inspections: [] }, ['v1']);
    expect(result.rows[0].stateLabel).toBe('Not sent');
    expect(result.rows[0].stateLabel).not.toMatch(/iPhone|device/);
  });

  it('keeps the photo COUNT on the row, without the custody qualifier', () => {
    // The count is why "my photos are gone" stopped being reported for
    // evidence that was sitting right there; "on this iPhone" was the fourth
    // narration of the header line and is gone.
    const result = model({ vehicles: [vehicle('v1')] }, [], [['v1', 8]]);
    expect(result.rows[0].photoLabel).toBe(`8 of ${REQUIRED_PHOTO_COUNT} photos`);
    expect(result.rows[0].photoLabel).not.toMatch(/iPhone|device/);
  });
});
