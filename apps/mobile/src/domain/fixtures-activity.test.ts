import { describe, expect, it } from 'vitest';
import { demoActivityEvents } from './fixtures-activity';
import { demoActivityEvents as activityById, demoLoads } from './fixtures';
import { visibleDemoDrivers } from './fixtures-drivers';

/**
 * Smoke findings 6 and 7 (2026-09-08). BC-10476's feed was BC-10482's, verbatim
 * — wrong lane, wrong gate, wrong driver — while the Dispatch list credited
 * BC-10476 to a different driver than its own activity log did. The fixture was
 * three constant rows with the load id substituted into the row ids only.
 */
describe('each demo load has its OWN activity feed', () => {
  it('shares no entry string with any other load', () => {
    const seen = new Map<string, string>();
    for (const load of demoLoads) {
      for (const event of demoActivityEvents(load)) {
        // The whole rendered sentence, not the id: ids were already unique
        // while every visible word was identical.
        const sentence = `${event.label}|${event.detail}|${event.actor}`;
        const owner = seen.get(sentence);
        expect(
          owner,
          `"${sentence}" appears on both ${owner} and ${load.loadNumber}`
        ).toBeUndefined();
        seen.set(sentence, load.loadNumber ?? load.id);
      }
    }
  });

  it('names the load’s OWN driver on every driver-side row', () => {
    for (const load of demoLoads) {
      const driverRows = demoActivityEvents(load).filter(
        (event) => event.kind === 'workflow' || event.kind === 'location'
      );
      for (const event of driverRows) {
        // Dispatch owns the assignment row; everything else is the driver's.
        if (event.label === 'Assigned to driver') continue;
        expect(event.actor, `${load.loadNumber}: ${event.label}`).toBe(
          load.driver?.name ?? 'Unassigned'
        );
      }
    }
  });

  it('never claims a signature the load’s own inspection does not carry', () => {
    // Finding 6: Movement said "Evidence due" while the feed below it on the
    // SAME screen said "Pickup inspection signed".
    for (const load of demoLoads) {
      const rows = load.inspections ?? (load.inspection ? [load.inspection] : []);
      const signed = rows.some((row) => row.pickupSignedAt);
      const claimsSigned = demoActivityEvents(load).some(
        (event) => event.label === 'Pickup inspection signed'
      );
      expect(claimsSigned, load.loadNumber ?? load.id).toBe(signed);
    }
  });

  it('quotes only its own lane', () => {
    for (const load of demoLoads) {
      const otherPlaces = demoLoads
        .filter((other) => other.id !== load.id)
        .flatMap((other) => [other.origin, other.destination])
        .filter(
          (place): place is string =>
            typeof place === 'string' &&
            place !== load.origin &&
            place !== load.destination
        );
      const text = demoActivityEvents(load)
        .map((event) => `${event.label} ${event.detail ?? ''}`)
        .join(' ');
      for (const place of otherPlaces) {
        expect(text, `${load.loadNumber} quotes ${place}`).not.toContain(place);
      }
    }
  });

  it('is what the id-keyed entry point returns', () => {
    expect(activityById('load-001')).toEqual(demoActivityEvents(demoLoads[0]));
  });
});

/**
 * Smoke finding 5: Team/Drivers reads "0 drivers" on every role while the demo
 * data names three drivers hauling loads. Wiring this is ONE line in the frozen
 * `app-provider.tsx`; this is the roster it will read.
 */
describe('visibleDemoDrivers', () => {
  it('carries the three named drivers the demo loads reference', () => {
    expect(visibleDemoDrivers('owner').map((driver) => driver.name)).toEqual([
      'Marcus Reed',
      'Nina Alvarez',
      'Owen Brooks',
    ]);
  });

  it('cannot disagree with the loads, because it is built from them', () => {
    const fromLoads = new Set(
      demoLoads.map((load) => load.driver?.id).filter(Boolean)
    );
    expect(new Set(visibleDemoDrivers('owner').map((d) => d.id))).toEqual(
      fromLoads
    );
  });

  it('shows a driver only themselves, the same rule visibleDemoLoads applies', () => {
    expect(visibleDemoDrivers('driver').map((driver) => driver.id)).toEqual([
      'driver-001',
    ]);
  });
});
