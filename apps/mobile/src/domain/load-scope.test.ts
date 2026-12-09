import { describe, expect, it } from 'vitest';

import {
  activeLoadsInRouteOrder,
  completedLoads,
  isActiveLoad,
  isCancelledLoad,
  isCompletedLoad,
  nextActionDueAt,
} from './load-scope';
import { todayModel } from './today';
import type { Cents, DashboardMetricKey, MobileLoad } from './types';

function load(overrides: Partial<MobileLoad> & { id: string }): MobileLoad {
  return {
    loadNumber: overrides.id,
    status: 'Pending',
    origin: 'Newark, NJ',
    destination: 'Raleigh, NC',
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
    vehicles: [],
    customerName: 'Acme',
    pickupNotes: null,
    deliveryNotes: null,
    specialInstructions: null,
    delayReason: null,
    driver: null,
    isCod: false,
    driverPayCents: null,
    codAmountCents: null,
    grossRateCents: null,
    ...overrides,
  } as MobileLoad;
}

describe('load scope', () => {
  it('treats Cancelled as neither active nor completed', () => {
    const cancelled = load({ id: 'c', status: 'Cancelled' });
    expect(isCancelledLoad(cancelled)).toBe(true);
    expect(isActiveLoad(cancelled)).toBe(false);
    expect(isCompletedLoad(cancelled)).toBe(false);
  });

  it('counts only Delivered as completed', () => {
    const rows = [
      load({ id: 'a', status: 'Delivered' }),
      load({ id: 'b', status: 'Cancelled' }),
      load({ id: 'c', status: 'InTransit' }),
    ];
    expect(completedLoads(rows).map((row) => row.id)).toEqual(['a']);
  });

  it('orders active work by its next appointment, not by arrival order', () => {
    const rows = [
      load({ id: 'late', pickupDate: '2026-08-20T10:00:00.000Z' }),
      load({ id: 'early', pickupDate: '2026-08-14T09:00:00.000Z' }),
      load({ id: 'cancelled', status: 'Cancelled', pickupDate: '2026-08-01T09:00:00.000Z' }),
      load({ id: 'delivered', status: 'Delivered', pickupDate: '2026-08-02T09:00:00.000Z' }),
    ];
    expect(activeLoadsInRouteOrder(rows).map((row) => row.id)).toEqual([
      'early',
      'late',
    ]);
  });

  it('uses the delivery appointment once freight is aboard', () => {
    const inTransit = load({
      id: 't',
      status: 'InTransit',
      pickupDate: '2026-08-01T09:00:00.000Z',
      deliveryDate: '2026-08-25T09:00:00.000Z',
    });
    expect(nextActionDueAt(inTransit)).toBe(Date.parse('2026-08-25T09:00:00.000Z'));
  });

  it('sorts undated loads last while keeping their relative order', () => {
    const rows = [
      load({ id: 'undated-1' }),
      load({ id: 'dated', pickupDate: '2026-08-14T09:00:00.000Z' }),
      load({ id: 'undated-2' }),
    ];
    expect(activeLoadsInRouteOrder(rows).map((row) => row.id)).toEqual([
      'dated',
      'undated-1',
      'undated-2',
    ]);
  });

  it('ignores an unparseable date instead of ranking it first', () => {
    const rows = [
      load({ id: 'broken', pickupDate: 'not-a-date' }),
      load({ id: 'good', pickupDate: '2026-08-14T09:00:00.000Z' }),
    ];
    expect(nextActionDueAt(rows[0])).toBeNull();
    expect(activeLoadsInRouteOrder(rows).map((row) => row.id)).toEqual([
      'good',
      'broken',
    ]);
  });
});

describe('driver Today numbers', () => {
  const rows = [
    load({
      id: 'active',
      status: 'InTransit',
      driverPayCents: 50_000 as Cents,
      codAmountCents: 25_000 as Cents,
    }),
    load({
      id: 'cancelled',
      status: 'Cancelled',
      driverPayCents: 90_000 as Cents,
      codAmountCents: 90_000 as Cents,
    }),
    load({
      id: 'delivered',
      status: 'Delivered',
      driverPayCents: 70_000 as Cents,
      codAmountCents: 70_000 as Cents,
    }),
  ];

  it('excludes Cancelled and Delivered money from driver pay and COD', () => {
    const metrics = todayModel('driver', rows).metrics;
    const value = (key: DashboardMetricKey) =>
      metrics.find((metric) => metric.key === key)?.value;

    expect(value('driver.activeLoads')).toBe('1');
    // $500 only — not the $2,100 the unscoped sum produced.
    expect(value('driver.pay')).toBe('$500');
    expect(value('driver.cod')).toBe('$250');
  });

  it('exposes driver pay and COD under stable keys the Today strip can find', () => {
    // Regression guard: the Today strip used to look these up by label, so
    // rewording the copy blanked the driver's pay to an em dash with every
    // other gate still green. Keys must survive any future copy change.
    const metrics = todayModel('driver', rows).metrics;
    const keys = metrics.map((metric) => metric.key);
    expect(keys).toContain('driver.pay');
    expect(keys).toContain('driver.cod');
  });

  it('never proposes cancelled work as the next action', () => {
    const model = todayModel('driver', [
      load({ id: 'cancelled', status: 'Cancelled' }),
      load({ id: 'live', status: 'Pending', pickupDate: '2026-08-14T09:00:00.000Z' }),
    ]);
    expect(model.action.loadId).toBe('live');
  });
});
