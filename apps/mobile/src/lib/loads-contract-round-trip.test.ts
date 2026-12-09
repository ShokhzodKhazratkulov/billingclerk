import { describe, expect, it } from 'vitest';
import {
  inspectionProgress,
  nextVehicleAwaitingInspection,
  vehicleAccountability,
  vehiclesAwaitingInspection,
} from '@/domain/vehicle-progress';
import type { MobileLoad } from '@/domain/types';
import { loadsSchema } from './schemas';

/** The app casts the parsed payload the same way (`app-provider.tsx:246`); the
 *  brand on `Cents` is the only thing the schema cannot express. */
const parseLoads = (payload: unknown): MobileLoad[] =>
  loadsSchema.parse(payload).loads as unknown as MobileLoad[];

/**
 * The multi-vehicle logic, exercised THROUGH the parser.
 *
 * Every other test of this behaviour builds a `MobileLoad` object by hand, so
 * none of them could see that `loadsSchema` did not declare `inspections` at
 * all, nor `vehicleId` on the singular `inspection`. A zod object strips what it
 * does not declare, so on real responses every per-vehicle question collapsed to
 * "no inspection matches this car": a driver who signed car 1 of 3 was routed
 * straight back to car 1, which is the exact dead end PR #350 was written to
 * remove. The fix was correct and the contract discarded its input.
 *
 * These cases start from a payload shaped like the server's, so a field dropped
 * from the schema fails here instead of on a driver's phone.
 */

function serverPayload() {
  return {
    loads: [
      {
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
        vehicleInfo: '3 vehicles',
        vehicleColor: null,
        vehicleType: null,
        // Populated on purpose. This guard exists for C-27 — zod silently
        // dropping the field a fix depends on — and every fixture here carried
        // `vin: null` / `rawVin: null` through the release whose headline change
        // was sending the driver the whole VIN. A null fixture cannot observe a
        // field being dropped. Each `vinLast6` is the last six of its own
        // `rawVin` because the server derives it that way (`vinLastSix`), so a
        // disagreeing pair is not a payload the server could emit.
        vin: '1G1ZD5ST8LF051234',
        vinLast6: '051234',
        vehicles: [
          {
            id: 'v1',
            vehicleInfo: 'Car one',
            rawVin: '1G1ZD5ST8LF051234',
            vehicleColor: null,
            vinLast6: '051234',
            exception: null,
          },
          {
            id: 'v2',
            vehicleInfo: 'Car two',
            rawVin: '3FA6P0H74JR147890',
            vehicleColor: null,
            vinLast6: '147890',
            exception: null,
          },
          {
            id: 'v3',
            vehicleInfo: 'Car three',
            rawVin: '5TDZA23C13S062145',
            vehicleColor: null,
            vinLast6: '062145',
            exception: {
              id: 'exception-1',
              vehicleId: 'v3',
              code: 'VehicleMissing',
              status: 'Acknowledged',
              summary: 'Not at this facility',
              reportedAt: '2026-08-14T11:00:00.000Z',
              waivedAt: '2026-08-14T12:00:00.000Z',
              waiveReason: 'Auction will release it on the next run',
            },
          },
        ],
        customerName: 'Keystone',
        pickupNotes: null,
        deliveryNotes: null,
        specialInstructions: null,
        delayReason: null,
        driver: { id: 'driver-1', name: 'Marcus Reed', phone: null },
        isCod: false,
        driverPayCents: 100,
        codAmountCents: null,
        grossRateCents: null,
        invoiceStatus: null,
        dueDate: null,
        paidAmountCents: null,
        inspection: {
          id: 'insp-1',
          status: 'PickupSigned',
          vehicleId: 'v1',
          pickupSignedAt: '2026-08-14T10:00:00.000Z',
          deliverySignedAt: null,
        },
        inspections: [
          {
            id: 'insp-1',
            status: 'PickupSigned',
            vehicleId: 'v1',
            pickupSignedAt: '2026-08-14T10:00:00.000Z',
            deliverySignedAt: null,
          },
        ],
        // No `vehicleId` key at all — that absence is what makes it load-level,
        // and it is the shape the serializer emits after stripping the column.
        loadExceptions: [
          {
            id: 'exception-load-1',
            code: 'GateClosed',
            status: 'Open',
            summary: 'Terminal gate closed until 06:00',
            reportedAt: '2026-08-14T09:00:00.000Z',
            waivedAt: null,
            waiveReason: null,
          },
        ],
        workflow: {
          state: 'VinVerified' as const,
          nextCommand: 'confirm-pickup-inspection' as const,
          nextActionLabel: 'Confirm pickup inspection',
          completedSteps: 3,
          totalSteps: 8,
          vehicleId: 'v1',
        },
      },
    ],
  };
}

describe('the loads contract keeps what the multi-vehicle logic reads', () => {
  it('does not strip the per-vehicle inspection array', () => {
    const load = parseLoads(serverPayload())[0];
    expect(load.inspections).toHaveLength(1);
    expect(load.inspections?.[0].vehicleId).toBe('v1');
  });

  it('does not strip the load-level exceptions', () => {
    const load = parseLoads(serverPayload())[0];
    // The row has to survive INTACT, not merely as a non-empty array: an
    // exception whose summary was dropped names nothing, which is the same
    // blank screen the query filter used to produce.
    expect(load.loadExceptions).toEqual([
      {
        id: 'exception-load-1',
        code: 'GateClosed',
        status: 'Open',
        summary: 'Terminal gate closed until 06:00',
        reportedAt: '2026-08-14T09:00:00.000Z',
        waivedAt: null,
        waiveReason: null,
      },
    ]);
  });

  it('keeps a load-level exception out of the per-vehicle attachment', () => {
    const load = parseLoads(serverPayload())[0];
    // The two halves of the split must not overlap. v3's exception is its own;
    // no vehicle inherits the load-level one.
    expect(load.vehicles.filter((vehicle) => vehicle.exception).map((v) => v.id)).toEqual([
      'v3',
    ]);
    expect(load.vehicles.map((vehicle) => vehicle.exception?.id ?? null)).toEqual([
      null,
      null,
      'exception-1',
    ]);
  });

  it('hydrates a snapshot cached before load exceptions existed', () => {
    const payload = serverPayload();
    delete (payload.loads[0] as { loadExceptions?: unknown }).loadExceptions;
    // Absent must mean "none known", never a parse failure that costs the
    // driver the whole load list while they are offline.
    expect(parseLoads(payload)[0].loadExceptions).toEqual([]);
  });

  it('keeps vehicleId on the singular inspection too', () => {
    const load = parseLoads(serverPayload())[0];
    expect(load.inspection?.vehicleId).toBe('v1');
  });

  it('routes the driver to the NEXT uninspected car, not back to the signed one', () => {
    const load = parseLoads(serverPayload())[0];
    expect(vehiclesAwaitingInspection(load, 'Pickup').map((v) => v.id)).toEqual(['v2']);
    expect(nextVehicleAwaitingInspection(load, 'Pickup')?.id).toBe('v2');
  });

  it('counts the signed car as done and the released one apart from it', () => {
    const load = parseLoads(serverPayload())[0];
    expect(inspectionProgress(load, 'Pickup')).toEqual({
      done: 1,
      total: 3,
      waived: 1,
    });
  });

  it('carries the office release through the parser', () => {
    const load = parseLoads(serverPayload())[0];
    const released = load.vehicles[2];
    expect(vehicleAccountability(load, released, 'Pickup')).toEqual({
      state: 'waived',
      reason: 'Auction will release it on the next run',
    });
  });

  // The release that gave drivers the whole VIN shipped with this guard's
  // fixtures still on the redaction-era nulls, so the one test written to catch
  // the parse layer discarding a field (C-27) could not have observed the VIN
  // being discarded. Assert on POPULATED values: a schema mutation that
  // transforms the field to null slips past every null-versus-undefined
  // assertion in the compat suite, and is caught only here.
  it('carries the whole VIN through the parser, per vehicle', () => {
    const load = parseLoads(serverPayload())[0];
    expect(load.vin).toBe('1G1ZD5ST8LF051234');
    expect(load.vehicles.map((vehicle) => vehicle.rawVin)).toEqual([
      '1G1ZD5ST8LF051234',
      '3FA6P0H74JR147890',
      '5TDZA23C13S062145',
    ]);
    expect(load.vehicles.map((vehicle) => vehicle.vinLast6)).toEqual([
      '051234',
      '147890',
      '062145',
    ]);
  });

  it('still hydrates a snapshot cached before any of these fields existed', () => {
    const payload = serverPayload();
    const legacy = payload.loads[0] as Record<string, unknown>;
    delete legacy.inspections;
    delete (legacy.inspection as Record<string, unknown>).vehicleId;
    for (const vehicle of legacy.vehicles as Record<string, unknown>[]) {
      delete vehicle.vinLast6;
      delete vehicle.exception;
    }
    delete legacy.vinLast6;

    const load = parseLoads(payload)[0];
    expect(load.inspections).toBeUndefined();
    expect(load.inspection?.vehicleId).toBeNull();
    expect(load.vehicles.every((vehicle) => vehicle.exception === null)).toBe(true);
    // The VIN survives the offline-snapshot branch too, not only a fresh
    // response — this is the shape a phone hydrates from cold storage.
    expect(load.vin).toBe('1G1ZD5ST8LF051234');
    expect(load.vehicles[0].rawVin).toBe('1G1ZD5ST8LF051234');
  });
});
