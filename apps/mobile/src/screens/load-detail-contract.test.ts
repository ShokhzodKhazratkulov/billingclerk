import { describe, expect, it } from 'vitest';
import { cents } from '@/domain/format';
import type { MobileLoad } from '@/domain/types';
import {
  inspectionSectionContent,
  loadHandoffNotes,
  loadIdentitySummary,
  loadMoneyRows,
  timelineRailStops,
  timelineStopAccountability,
} from './load-detail-contract';

function load(overrides: Partial<MobileLoad> = {}): MobileLoad {
  return {
    codAmountCents: null,
    customerName: 'Acme Auto Logistics',
    delayReason: null,
    destination: 'Raleigh, NC',
    destinationAddress: '2150 Capital Boulevard, Raleigh, NC 27604',
    destinationContact: null,
    driverPayCents: 45000,
    grossRateCents: 90000,
    id: 'load-1',
    inspection: null,
    invoiceStatus: null,
    isCod: false,
    loadNumber: 'BC-10482',
    origin: 'Manheim, PA',
    originAddress: '1190 Lancaster Road, Manheim, PA 17545',
    originContact: null,
    pickupDate: '2026-07-24T00:00:00.000Z',
    promisedDeliveryDate: '2026-07-25T00:00:00.000Z',
    status: 'InTransit',
    vehicleColor: 'Alpine White',
    vehicleInfo: '2024 BMW X5',
    vehicles: [],
    vin: '5UXCR6C04R9R10482',
    vinLast6: null,
    ...overrides,
  } as unknown as MobileLoad;
}

describe('loadIdentitySummary — one headline, everything else collapses', () => {
  it('reads the plain status off a normal load', () => {
    const summary = loadIdentitySummary(load({ status: 'InTransit' }));
    expect(summary.statusLabel).toBe('In Transit');
    expect(summary.statusTone).toBe('info');
  });

  it('overrides status to "At risk" / warning when a delay reason is set, regardless of the raw status', () => {
    const summary = loadIdentitySummary(
      load({ delayReason: 'Weather hold', status: 'InTransit' })
    );
    expect(summary.statusLabel).toBe('At risk');
    expect(summary.statusTone).toBe('warning');
  });

  it('reads Delivered as the success tone', () => {
    const summary = loadIdentitySummary(load({ status: 'Delivered' }));
    expect(summary.statusTone).toBe('success');
  });

  it('joins vehicle info and color onto one line, and drops the separator when color is missing', () => {
    expect(loadIdentitySummary(load({ vehicleColor: 'Alpine White' })).vehicleLine).toBe(
      '2024 BMW X5 · Alpine White'
    );
    expect(loadIdentitySummary(load({ vehicleColor: null })).vehicleLine).toBe('2024 BMW X5');
  });

  it('falls back to a vehicle count when vehicleInfo is null', () => {
    expect(
      loadIdentitySummary(
        load({ vehicleColor: null, vehicleInfo: null, vehicles: [{}, {}] as never })
      ).vehicleLine
    ).toBe('2 vehicle');
  });

  it('prefers the full VIN and falls back to the last-6 form', () => {
    const full = loadIdentitySummary(load({ vin: '5UXCR6C04R9R10482', vinLast6: null }));
    expect(full.vinLine).toBe('VIN 5UXCR6C04R9R10482');
    expect(full.vinAccessibilityLabel).toBe('VIN 5 U X C R 6 C 0 4 R 9 R 1 0 4 8 2');

    const last6 = loadIdentitySummary(load({ vin: null, vinLast6: 'R10482' }));
    expect(last6.vinLine).toBe('VIN …R10482');
    expect(last6.vinAccessibilityLabel).toBe('VIN ending R 1 0 4 8 2');

    const neither = loadIdentitySummary(load({ vin: null, vinLast6: null }));
    expect(neither.vinLine).toBeNull();
    expect(neither.vinAccessibilityLabel).toBeNull();
  });
});

describe('timelineRailStops', () => {
  it('reads pickup evidence off inspection.pickupSignedAt, independent of delivery', () => {
    const [pickup, delivery] = timelineRailStops(
      load({
        inspection: {
          deliverySignedAt: null,
          id: 'i1',
          pickupSignedAt: '2026-07-24T12:00:00.000Z',
          status: 'PickupInspected',
        },
      })
    );
    expect(pickup.evidenceState).toBe('Evidence signed');
    expect(delivery.evidenceState).toBe('Evidence due');
  });

  it('reads delivery evidence off inspection.deliverySignedAt', () => {
    const [pickup, delivery] = timelineRailStops(
      load({
        inspection: {
          deliverySignedAt: '2026-07-25T12:00:00.000Z',
          id: 'i1',
          pickupSignedAt: '2026-07-24T12:00:00.000Z',
          status: 'DeliveryInspected',
        },
      })
    );
    expect(pickup.evidenceState).toBe('Evidence signed');
    expect(delivery.evidenceState).toBe('Evidence signed');
  });

  it('marks both stops "Evidence due" with no inspection at all', () => {
    const [pickup, delivery] = timelineRailStops(load({ inspection: null }));
    expect(pickup.evidenceState).toBe('Evidence due');
    expect(delivery.evidenceState).toBe('Evidence due');
  });

  it('carries the rail its own completed/exception booleans (B1-12, package A rail prop)', () => {
    const [signedPickup, dueDelivery] = timelineRailStops(
      load({
        delayReason: 'Auction release pending',
        inspection: {
          deliverySignedAt: null,
          id: 'i1',
          pickupSignedAt: '2026-07-24T12:00:00.000Z',
          status: 'PickupInspected',
        },
      })
    );
    expect(signedPickup.completed).toBe(true);
    expect(signedPickup.exception).toBe(true);
    expect(dueDelivery.completed).toBe(false);
    // The load's exception rides the pickup leg only — a delivery leg is
    // never "the reason" for a pickup problem.
    expect(dueDelivery.exception).toBe(false);
  });

  it('agrees exactly with timelineStopAccountability for the same load', () => {
    const testLoad = load({
      inspection: {
        deliverySignedAt: '2026-07-25T12:00:00.000Z',
        id: 'i1',
        pickupSignedAt: '2026-07-24T12:00:00.000Z',
        status: 'DeliveryInspected',
      },
    });
    const [pickup, delivery] = timelineRailStops(testLoad);
    const accountability = timelineStopAccountability(testLoad);
    expect(pickup.completed).toBe(accountability.pickup.completed);
    expect(pickup.exception).toBe(accountability.pickup.exception);
    expect(delivery.completed).toBe(accountability.delivery.completed);
    expect(delivery.exception).toBe(accountability.delivery.exception);
  });

  it('formats pickup/delivery dates in UTC day-grain, never the local-timezone previous day', () => {
    const [pickup, delivery] = timelineRailStops(
      load({
        // 00:00 UTC on the 25th is still the 24th in every US timezone — a
        // local-timezone formatter reads this as "Jul 24".
        pickupDate: '2026-07-25T00:00:00.000Z',
        promisedDeliveryDate: '2026-07-26T00:00:00.000Z',
      })
    );
    expect(pickup.date).toBe('Jul 25');
    expect(delivery.date).toBe('Jul 26');
  });

  it('carries the pickup/delivery kind and phone availability straight through', () => {
    const [pickup, delivery] = timelineRailStops(
      load({ destinationContact: null, originContact: '555-0100' })
    );
    expect(pickup.kind).toBe('pickup');
    expect(pickup.phoneAvailable).toBe(true);
    expect(delivery.kind).toBe('delivery');
    expect(delivery.phoneAvailable).toBe(false);
  });
});

describe('loadMoneyRows', () => {
  it('shows the driver payout to a driver, never the gross rate', () => {
    const rows = loadMoneyRows(
      load({ driverPayCents: cents(45000), grossRateCents: cents(90000) }),
      'driver'
    );
    expect(rows).toEqual([
      { id: 'primary', label: 'Your payout', tone: 'default', valueCents: 45000, valueText: null },
    ]);
  });

  it('shows the gross rate and an invoice row to office roles, never the driver payout', () => {
    const rows = loadMoneyRows(
      load({ driverPayCents: cents(45000), grossRateCents: cents(90000), invoiceStatus: 'Paid' }),
      'dispatcher'
    );
    expect(rows).toEqual([
      { id: 'primary', label: 'Gross rate', tone: 'default', valueCents: 90000, valueText: null },
      { id: 'invoice', label: 'Invoice', tone: 'default', valueCents: null, valueText: 'Paid' },
    ]);
  });

  it('defaults the invoice row to "Pending" text when invoiceStatus is null — never a coerced 0', () => {
    const rows = loadMoneyRows(load({ invoiceStatus: null }), 'owner');
    expect(rows.find((row) => row.id === 'invoice')).toEqual({
      id: 'invoice',
      label: 'Invoice',
      tone: 'default',
      valueCents: null,
      valueText: 'Pending',
    });
  });

  it('adds a COD row, tone warning, only when the load is COD — driver keeps it, office keeps it', () => {
    const codLoad = load({ codAmountCents: cents(12000), isCod: true });
    expect(loadMoneyRows(codLoad, 'driver')).toContainEqual({
      id: 'cod',
      label: 'Collect at delivery',
      tone: 'warning',
      valueCents: 12000,
      valueText: null,
    });
    expect(loadMoneyRows(codLoad, 'owner')).toContainEqual({
      id: 'cod',
      label: 'Collect at delivery',
      tone: 'warning',
      valueCents: 12000,
      valueText: null,
    });
  });

  it('omits the COD row entirely when the load is not COD', () => {
    const rows = loadMoneyRows(load({ isCod: false }), 'driver');
    expect(rows.some((row) => row.id === 'cod')).toBe(false);
  });
});

describe('loadHandoffNotes — only the notes that are actually present', () => {
  it('is empty when none of the three fields are set', () => {
    expect(
      loadHandoffNotes(
        load({ deliveryNotes: null, pickupNotes: null, specialInstructions: null })
      )
    ).toEqual([]);
  });

  it('includes only the fields that are present, in pickup/delivery/special order', () => {
    const rows = loadHandoffNotes(
      load({
        deliveryNotes: null,
        pickupNotes: 'Gate code 4471',
        specialInstructions: 'Text dispatch after release.',
      })
    );
    expect(rows).toEqual([
      { id: 'pickup', label: 'Pickup', value: 'Gate code 4471' },
      { id: 'special', label: 'Special', value: 'Text dispatch after release.' },
    ]);
  });

  it('treats a whitespace-only note as absent', () => {
    expect(
      loadHandoffNotes(
        load({ deliveryNotes: '   ', pickupNotes: null, specialInstructions: null })
      )
    ).toEqual([]);
  });
});

describe('inspectionSectionContent', () => {
  it('is complete when the phase is null', () => {
    const content = inspectionSectionContent(load(), null, false);
    expect(content.complete).toBe(true);
    expect(content.title).toBe('Inspection complete');
    expect(content.body).toBe('Pickup and delivery evidence are signed.');
  });

  it('names the pending phase in the title when one is open', () => {
    const content = inspectionSectionContent(load(), 'Pickup', false);
    expect(content.complete).toBe(false);
    expect(content.title).toBe('Pickup inspection');
  });

  it('quotes the inspection status verbatim, appending the offline clause only when something is unsent', () => {
    const withVehicle = load({
      inspection: {
        deliverySignedAt: null,
        id: 'i1',
        pickupSignedAt: null,
        status: 'PickupInspected',
      },
      vehicles: [{ id: 'v1' }] as never,
    });
    expect(inspectionSectionContent(withVehicle, 'Delivery', true).body).toBe(
      'Pickup Inspected · saved evidence remains available offline'
    );
    // The permanently-visible reassurance clause used to print regardless of
    // whether anything was actually queued. `hasUnsentEvidence: false` means
    // the offline queue is empty for this load — the clause must not print.
    expect(inspectionSectionContent(withVehicle, 'Delivery', false).body).toBe(
      'Pickup Inspected'
    );
  });

  it('mode is prominent when the load has vehicle rows, even with no inspection yet', () => {
    const content = inspectionSectionContent(
      load({ inspection: null, vehicles: [{ id: 'v1' }] as never }),
      'Pickup',
      false
    );
    expect(content.mode).toBe('prominent');
    expect(content.body).toBe('Guided photos, condition notes, damage, and signature');
  });

  it('mode is prominent once any inspection has been recorded, even with zero vehicle rows', () => {
    const content = inspectionSectionContent(
      load({
        inspection: {
          deliverySignedAt: null,
          id: 'i1',
          pickupSignedAt: '2026-07-24T12:00:00.000Z',
          status: 'PickupInspected',
        },
        vehicles: [],
      }),
      'Delivery',
      false
    );
    expect(content.mode).toBe('prominent');
  });

  it('mode is compact only for the true empty case — no vehicles and no inspection ever recorded', () => {
    const content = inspectionSectionContent(load({ inspection: null, vehicles: [] }), 'Pickup', false);
    expect(content.mode).toBe('compact');
  });

  describe('the compact line reads STATE, never the generic "what an inspection is" copy', () => {
    it('"Not started" — no inspection record at all', () => {
      const content = inspectionSectionContent(load({ inspection: null, vehicles: [] }), 'Pickup', false);
      expect(content.body).toBe('Not started');
    });

    it('"Due" — a record exists but this phase is not yet signed', () => {
      const content = inspectionSectionContent(
        load({
          inspections: [
            { deliverySignedAt: null, id: 'i1', pickupSignedAt: null, status: 'Assigned' },
          ],
          vehicles: [],
        }),
        'Pickup',
        false
      );
      expect(content.body).toBe('Due');
    });

    it('"Signed {date} · {driver}" — this phase is signed', () => {
      const content = inspectionSectionContent(
        load({
          driver: { id: 'driver-1', name: 'Marcus Reed', phone: null },
          inspections: [
            {
              deliverySignedAt: null,
              id: 'i1',
              pickupSignedAt: '2026-07-24T09:00:00.000Z',
              status: 'PickupSigned',
            },
          ],
          vehicles: [],
        }),
        'Pickup',
        false
      );
      expect(content.body).toBe('Signed Jul 24 · Marcus Reed');
    });
  });
});

describe('timelineStopAccountability', () => {
  it('legacy single-VIN load (no vehicle rows) reads its own inspection record', () => {
    const result = timelineStopAccountability(
      load({
        inspection: {
          deliverySignedAt: null,
          id: 'i1',
          pickupSignedAt: '2026-07-24T09:00:00.000Z',
          status: 'PickupSigned',
        },
        vehicles: [],
      })
    );
    expect(result.pickup.completed).toBe(true);
    expect(result.delivery.completed).toBe(false);
  });

  it('multi-vehicle load requires EVERY vehicle signed or waived for that leg', () => {
    const signed = load({
      inspections: [
        { deliverySignedAt: null, id: 'i1', pickupSignedAt: '2026-07-24T09:00:00.000Z', status: 'x', vehicleId: 'v1' },
        { deliverySignedAt: null, id: 'i2', pickupSignedAt: '2026-07-24T09:00:00.000Z', status: 'x', vehicleId: 'v2' },
      ],
      vehicles: [
        { id: 'v1', rawVin: null, vehicleColor: null, vehicleInfo: null, vinLast6: null },
        { id: 'v2', rawVin: null, vehicleColor: null, vehicleInfo: null, vinLast6: null },
      ] as never,
    });
    expect(timelineStopAccountability(signed).pickup.completed).toBe(true);

    const oneMissing = load({
      inspections: [
        { deliverySignedAt: null, id: 'i1', pickupSignedAt: '2026-07-24T09:00:00.000Z', status: 'x', vehicleId: 'v1' },
      ],
      vehicles: [
        { id: 'v1', rawVin: null, vehicleColor: null, vehicleInfo: null, vinLast6: null },
        { id: 'v2', rawVin: null, vehicleColor: null, vehicleInfo: null, vinLast6: null },
      ] as never,
    });
    expect(timelineStopAccountability(oneMissing).pickup.completed).toBe(false);
  });

  it('carries the load\'s exception on the pickup leg only', () => {
    const atRisk = load({ delayReason: 'Auction release pending' });
    const result = timelineStopAccountability(atRisk);
    expect(result.pickup.exception).toBe(true);
    expect(result.delivery.exception).toBe(false);
  });
});
