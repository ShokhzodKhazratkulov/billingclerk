import { describe, expect, it } from 'vitest';
import {
  ACTIVE_WORK_TRIP_STATUSES,
  CLOSED_LOAD_STATUSES,
  isActiveDriverWork,
} from '@billingclerk/shared/mobile/active-work';
import { PTI_EQUIPMENT_EMPTY_REASONS } from '@billingclerk/shared/mobile/pti-contract';
import type { MobileDirectWorkLoad } from '@billingclerk/shared/mobile/trip-work-contract';
import type { MobileLoad } from '@/domain/types';
import {
  driverAvailabilityBadge,
  driverQueue,
  queueEntryPlace,
} from './today-screen-contract';

/**
 * The badge on the driver's Today header.
 *
 * `today-screen.tsx` passed `badgeLabel` with no `badgeTone`, and
 * `ScreenIdentityHeader` defaults that prop to 'success' — so "Off duty"
 * rendered with the same green dot as "Available" (smoke 2026-09-08). Green is
 * reserved for terminal-good (composition spec §4).
 */
describe('the driver availability badge', () => {
  it('is green only when the driver is actually available', () => {
    expect(driverAvailabilityBadge('Available')).toEqual({
      label: 'Available',
      tone: 'success',
    });
  });

  it('never draws a green dot over a driver who has gone off duty', () => {
    expect(driverAvailabilityBadge('OffDuty')).toEqual({
      label: 'Off duty',
      tone: 'neutral',
    });
  });

  it('falls back to a working, non-good state for a load or a legacy profile', () => {
    for (const status of ['OnLoad', null, undefined] as const) {
      expect(driverAvailabilityBadge(status)).toEqual({
        label: 'On route',
        tone: 'neutral',
      });
    }
  });

  it('never answers a tone without the label it belongs to', () => {
    // The defect was exactly a caller supplying one and not the other.
    for (const status of ['Available', 'OffDuty', 'OnLoad', null] as const) {
      const badge = driverAvailabilityBadge(status);
      expect(badge.label.length).toBeGreaterThan(0);
      expect(['success', 'action', 'neutral']).toContain(badge.tone);
    }
  });
});

/**
 * THE MEMBERSHIP TABLE (D-2026-0908-33).
 *
 * Both endpoints are simulated here from the SAME shared constants the server
 * builds its `where` clauses from, so this test fails the moment the phone and
 * the API stop agreeing about what the driver's work is.
 */
const CLOSED_STATUS = new Set<string>(CLOSED_LOAD_STATUSES);
const OWNING_TRIP = new Set<string>(ACTIVE_WORK_TRIP_STATUSES);

interface TableRow {
  loadStatus: string;
  workflowState: string;
  tripStatus: string | null;
  note: string;
}

const TABLE: readonly TableRow[] = [
  { loadStatus: 'Pending', workflowState: 'Assigned', tripStatus: null, note: 'healthy queue row' },
  { loadStatus: 'InTransit', workflowState: 'InTransit', tripStatus: null, note: 'healthy, next stop' },
  { loadStatus: 'Pending', workflowState: 'Acknowledged', tripStatus: null, note: 'healthy' },
  { loadStatus: 'Delivered', workflowState: 'DeliveryInspected', tripStatus: null, note: 'THE PRODUCTION ROW: office close, stale workflow' },
  { loadStatus: 'Delivered', workflowState: 'InTransit', tripStatus: null, note: 'TMA close, stale workflow' },
  { loadStatus: 'Delivered', workflowState: 'Completed', tripStatus: null, note: 'native close' },
  { loadStatus: 'Cancelled', workflowState: 'Assigned', tripStatus: null, note: 'cancelled with a live workflow row' },
  { loadStatus: 'Cancelled', workflowState: 'Cancelled', tripStatus: null, note: 'cancelled cleanly' },
  { loadStatus: 'Pending', workflowState: 'Completed', tripStatus: null, note: 'workflow closed ahead of the status' },
  { loadStatus: 'Pending', workflowState: 'Assigned', tripStatus: 'Planning', note: 'planning trip does not own it yet' },
  { loadStatus: 'Pending', workflowState: 'Assigned', tripStatus: 'Ready', note: 'was invisible-but-writable before the fix' },
  { loadStatus: 'InTransit', workflowState: 'InTransit', tripStatus: 'Released', note: 'the Trip instrument owns it' },
  { loadStatus: 'InTransit', workflowState: 'InTransit', tripStatus: 'InProgress', note: 'trip-owned' },
  { loadStatus: 'InTransit', workflowState: 'InTransit', tripStatus: 'AllDelivered', note: 'trip-owned' },
  { loadStatus: 'Pending', workflowState: 'Assigned', tripStatus: 'Completed', note: 'CAUSE #2: stuck row before the fix' },
  { loadStatus: 'Pending', workflowState: 'Assigned', tripStatus: 'Cancelled', note: 'cancelled trip releases it' },
  { loadStatus: 'Delivered', workflowState: 'Completed', tripStatus: 'Completed', note: 'clean' },
];

/** What GET /api/mobile/v1/work now returns for this row. */
function workPayload(row: TableRow): MobileDirectWorkLoad[] {
  const serverReturns =
    !CLOSED_STATUS.has(row.loadStatus) &&
    !(row.tripStatus !== null && OWNING_TRIP.has(row.tripStatus)) &&
    isActiveDriverWork({ status: row.loadStatus, workflowState: row.workflowState });
  return serverReturns ? [directWork(row)] : [];
}

/** What GET /api/mobile/v1/loads now returns for this row (active branch). */
function loadsPayload(row: TableRow): MobileLoad[] {
  const serverReturns =
    !CLOSED_STATUS.has(row.loadStatus) &&
    !(row.tripStatus !== null && OWNING_TRIP.has(row.tripStatus));
  return serverReturns ? [fullLoad(row)] : [];
}

function directWork(row: TableRow): MobileDirectWorkLoad {
  return {
    kind: 'direct',
    id: 'load-1',
    loadNumber: 'L-1',
    status: row.loadStatus,
    origin: 'Detroit, MI',
    destination: 'Columbus, OH',
    originAddress: null,
    destinationAddress: null,
    originContact: null,
    destinationContact: null,
    originLat: null,
    originLng: null,
    destinationLat: null,
    destinationLng: null,
    pickupDate: '2026-09-08T12:00:00.000Z',
    deliveryDate: null,
    promisedDeliveryDate: null,
    customerName: 'Customer A',
    pickupNotes: null,
    deliveryNotes: null,
    specialInstructions: null,
    delayReason: null,
    needsReview: false,
    driverPayCents: null,
    cod: { required: false, amountDueCents: null, collectedCents: null, outcome: null, collectedOn: null },
    vehicles: [],
    inspections: [],
    workflow: {
      state: row.workflowState,
      nextActionLabel: 'Confirm pickup',
      nextCommand: null,
      vehicleId: null,
    },
  } as unknown as MobileDirectWorkLoad;
}

function fullLoad(row: TableRow): MobileLoad {
  return {
    id: 'load-1',
    loadNumber: 'L-1',
    status: row.loadStatus,
    origin: 'Detroit, MI',
    destination: 'Columbus, OH',
    pickupDate: '2026-09-08T12:00:00.000Z',
    deliveryDate: null,
    promisedDeliveryDate: null,
    vehicleInfo: '2025 Ford F-150',
    vehicles: [],
    customerName: 'Customer A',
    isCod: false,
    workflow: {
      state: row.workflowState,
      nextActionLabel: 'Confirm pickup',
      nextCommand: null,
      vehicleId: null,
    },
  } as unknown as MobileLoad;
}

describe('driverQueue — one membership answer', () => {
  it.each(TABLE)(
    '$loadStatus / $workflowState / trip $tripStatus — $note',
    (row) => {
      const directWorkLoads = workPayload(row);
      const loads = loadsPayload(row);
      const queue = driverQueue({ directWorkLoads, loads, isDemo: false });

      // The queue IS the direct-work list. Never an intersection, never a
      // subtraction: there is nothing left over to render as "Assigned work
      // found", and the section counter counts exactly the rows drawn.
      expect(queue.map((entry) => entry.id)).toEqual(
        directWorkLoads.map((work) => work.id)
      );

      // Never a load the loads API would not list either — and never the
      // reverse, which is what hid work assigned to a Ready trip.
      const loadIds = new Set(loads.map((load) => load.id));
      for (const entry of queue) expect(loadIds.has(entry.id)).toBe(true);
      const activeByStatus = loads.filter((load) =>
        isActiveDriverWork({ status: load.status, workflowState: load.workflow.state })
      );
      expect(activeByStatus.map((load) => load.id)).toEqual(
        queue.map((entry) => entry.id)
      );
    }
  );

  it('joins the loads payload for display fields only, never for membership', () => {
    const row = TABLE[0];
    const queue = driverQueue({
      directWorkLoads: workPayload(row),
      loads: [],
      isDemo: false,
    });
    expect(queue).toHaveLength(1);
    expect(queue[0].load).toBeNull();
    expect(queue[0].vehicleLabel).toBeNull();
    expect(queue[0].loadNumber).toBe('L-1');
  });

  it('keeps the demo path on the seeded loads list', () => {
    const row = TABLE[0];
    const queue = driverQueue({
      directWorkLoads: [],
      loads: loadsPayload(row),
      isDemo: true,
    });
    expect(queue.map((entry) => entry.id)).toEqual(['load-1']);
    expect(queue[0].vehicleLabel).toBe('2025 Ford F-150');
  });

  it('sends the driver to the delivery end once the freight is aboard', () => {
    const pickup = driverQueue({
      directWorkLoads: workPayload(TABLE[0]),
      loads: [],
      isDemo: false,
    });
    const delivery = driverQueue({
      directWorkLoads: workPayload(TABLE[1]),
      loads: [],
      isDemo: false,
    });
    expect(queueEntryPlace(pickup[0])).toBe('Detroit, MI');
    expect(queueEntryPlace(delivery[0])).toBe('Columbus, OH');
  });

  it('cannot be contradicted by the PTI card — work is no longer a PTI reason', () => {
    // With `no_active_job` retired server-side (owner ruling 2026-09-08) there
    // is no table row where Today lists work while PTI says there is none.
    // Asserted as the PROPERTY, not as today's exact list (C-62): the reason
    // enum grows — `unit_out_of_service` landed with the PTI redesign — and a
    // frozen array would turn every honest addition into a false failure while
    // saying nothing about the contradiction this test exists to forbid.
    expect([...PTI_EQUIPMENT_EMPTY_REASONS]).not.toContain('no_active_job');
    expect([...PTI_EQUIPMENT_EMPTY_REASONS]).toContain('no_truck_linked');
  });
});
