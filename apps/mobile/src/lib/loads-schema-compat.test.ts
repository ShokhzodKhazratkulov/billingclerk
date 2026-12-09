import { describe, expect, it } from 'vitest';
import { demoLoads } from '@/domain/fixtures';
import { loadsSchema } from './schemas';

/**
 * The geocoded coordinate fields (#326) are declared
 * `.nullable().optional().default(null)` for ONE reason: an offline snapshot
 * cached by a pre-#326 build has no such keys, and rehydrating it must not
 * fail the whole loads parse (which would cost a driver their offline
 * floor). This test IS that scenario — if someone "simplifies" the schema to
 * plain `.nullable()`, it goes red.
 *
 * Built from a real fixture (which conforms to MobileLoad) rather than a
 * hand-forged literal, so schema evolution keeps this test honest.
 */

function withoutCoordKeys(load: (typeof demoLoads)[number]) {
  const { originLat, originLng, destLat, destLng, ...legacy } = load;
  void originLat;
  void originLng;
  void destLat;
  void destLng;
  return legacy;
}

describe('loadsSchema coordinate back-compat', () => {
  it('parses a pre-#326 snapshot (no coord keys) to explicit nulls', () => {
    const parsed = loadsSchema.parse({
      loads: [withoutCoordKeys(demoLoads[0])],
    });
    expect(parsed.loads[0].originLat).toBeNull();
    expect(parsed.loads[0].originLng).toBeNull();
    expect(parsed.loads[0].destLat).toBeNull();
    expect(parsed.loads[0].destLng).toBeNull();
  });

  it('passes through server-sent coordinates and nulls unchanged', () => {
    const parsed = loadsSchema.parse({ loads: [demoLoads[0], demoLoads[1]] });
    // demoLoads[0] carries the real Manheim→Raleigh lane; demoLoads[1] is
    // the not-yet-geocoded shape.
    expect(parsed.loads[0].originLat).toBeCloseTo(40.1637);
    expect(parsed.loads[0].destLng).toBeCloseTo(-78.6082);
    expect(parsed.loads[1].originLat).toBeNull();
    expect(parsed.loads[1].destLat).toBeNull();
  });
});

describe('loadsSchema VIN nullability', () => {
  it('parses a snapshot cached before vinLast6 existed to explicit nulls', () => {
    const multiVehicle = demoLoads.find((load) => load.vehicles.length > 1);
    if (!multiVehicle) throw new Error('demo fixtures must carry a multi-vehicle load');

    const { vinLast6, vehicles, ...legacyLoad } = multiVehicle;
    void vinLast6;
    const parsed = loadsSchema.parse({
      loads: [
        {
          ...legacyLoad,
          vehicles: vehicles.map((vehicle) => {
            const { vinLast6: vehicleLast6, ...legacyVehicle } = vehicle;
            void vehicleLast6;
            return legacyVehicle;
          }),
        },
      ],
    });

    expect(parsed.loads[0].vinLast6).toBeNull();
    expect(parsed.loads[0].vehicles.length).toBeGreaterThan(1);
    expect(
      parsed.loads[0].vehicles.every((vehicle) => vehicle.vinLast6 === null)
    ).toBe(true);
  });

  // Not a role redaction — `Vehicle.rawVin` is optional in the schema, so a car
  // can genuinely reach the phone with no VIN recorded. This is also the shape
  // of a snapshot cached by a build older than 7985f22, which is why the case
  // stays: both are real hydration paths.
  it('accepts a load whose vehicles carry no VIN at all', () => {
    const multiVehicle = demoLoads.find((load) => load.vehicles.length > 1);
    if (!multiVehicle) throw new Error('demo fixtures must carry a multi-vehicle load');

    const parsed = loadsSchema.parse({
      loads: [
        {
          ...multiVehicle,
          vin: null,
          vehicles: multiVehicle.vehicles.map((vehicle) => ({
            ...vehicle,
            rawVin: null,
          })),
        },
      ],
    });

    expect(parsed.loads[0].vin).toBeNull();
    expect(parsed.loads[0].vinLast6).toBeNull();
    expect(parsed.loads[0].vehicles.every((vehicle) => vehicle.rawVin === null)).toBe(
      true
    );
    expect(parsed.loads[0].vehicles.map((vehicle) => vehicle.vinLast6)).toEqual(
      multiVehicle.vehicles.map((vehicle) => vehicle.vinLast6)
    );
    expect(parsed.loads[0].vehicles[0].vinLast6).toBe('051234');
  });
});
