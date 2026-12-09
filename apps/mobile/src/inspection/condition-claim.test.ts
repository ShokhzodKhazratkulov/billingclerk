import { describe, expect, it } from 'vitest';
import { conditionClaimSentence } from './condition-claim';

/** Inspected, no marks, and NOBODY stated a condition. The state that used to
 *  be indistinguishable from a genuinely clean car. */
const silent = {
  marks: 0,
  vehiclesWithMarks: 0,
  signedVehicles: 0,
  attestedVehicles: 0,
};
/** Every vehicle reviewed and reported clean, by the driver, on this device. */
const attested = (n: number) => ({
  marks: 0,
  vehiclesWithMarks: 0,
  signedVehicles: n,
  attestedVehicles: n,
});

describe('conditionClaimSentence — the four states', () => {
  it('reports exceptions across the vehicles that have them', () => {
    expect(
      conditionClaimSentence(
        { marks: 2, vehiclesWithMarks: 1, signedVehicles: 3, attestedVehicles: 0 },
        { inspected: 3, total: 3 }
      )
    ).toBe('2 condition exceptions recorded across 1 of 3 vehicles.');
  });

  it('never says "no damage" — it names what was recorded', () => {
    const sentence = conditionClaimSentence(
      { marks: 1, vehiclesWithMarks: 1, signedVehicles: 3, attestedVehicles: 0 },
      { inspected: 3, total: 3 }
    );
    expect(sentence).toBe('1 condition exception recorded across 1 of 3 vehicles.');
    expect(sentence.toLowerCase()).not.toContain('no damage');
  });

  it('refuses to claim cleanliness over a vehicle nobody inspected', () => {
    // Two of three vehicles are signed and neither has a mark. Reporting "no
    // exceptions for 3 vehicles" would be a false claim about the third, made
    // on the driver's behalf, on a legal artifact.
    expect(conditionClaimSentence(silent, { inspected: 2, total: 3 })).toBe(
      '1 vehicle not yet inspected.'
    );
    expect(conditionClaimSentence(silent, { inspected: 0, total: 3 })).toBe(
      '3 vehicles not yet inspected.'
    );
  });

  it('separates "inspected but not stated" from "not yet inspected"', () => {
    // THE POINT of the fourth sentence. Every vehicle is inspected, no marks
    // exist, and no driver has said the cars are clean. Before this branch the
    // surface printed the clean claim here — a positive assertion about a
    // vehicle nobody had asserted anything about.
    expect(conditionClaimSentence(silent, { inspected: 3, total: 3 })).toBe(
      '3 vehicles inspected but condition not stated.'
    );
    expect(
      conditionClaimSentence(
        { ...silent, attestedVehicles: 2 },
        { inspected: 3, total: 3 }
      )
    ).toBe('1 vehicle inspected but condition not stated.');
    // The two sentences must be tellable apart at a glance: same numerator,
    // different verb, and neither is a substring of the other.
    const notInspected = conditionClaimSentence(silent, { inspected: 2, total: 3 });
    const notStated = conditionClaimSentence(
      { ...silent, attestedVehicles: 2 },
      { inspected: 3, total: 3 }
    );
    expect(notInspected).not.toBe(notStated);
  });

  it('makes the clean claim only when every accountable vehicle is ATTESTED', () => {
    expect(conditionClaimSentence(attested(3), { inspected: 3, total: 3 })).toBe(
      'No condition exceptions recorded for 3 vehicles.'
    );
  });

  it('says the same things for a one-car load', () => {
    // One car and nine cars use the same surfaces. The one-vehicle case is the
    // one a multi-vehicle fixture never covers.
    expect(conditionClaimSentence(attested(1), { inspected: 1, total: 1 })).toBe(
      'No condition exceptions recorded for 1 vehicle.'
    );
    expect(conditionClaimSentence(silent, { inspected: 0, total: 1 })).toBe(
      '1 vehicle not yet inspected.'
    );
    expect(conditionClaimSentence(silent, { inspected: 1, total: 1 })).toBe(
      '1 vehicle inspected but condition not stated.'
    );
    expect(
      conditionClaimSentence(
        { marks: 1, vehiclesWithMarks: 1, signedVehicles: 1, attestedVehicles: 0 },
        { inspected: 1, total: 1 }
      )
    ).toBe('1 condition exception recorded across 1 of 1 vehicle.');
  });

  it('treats a load with no accountable vehicles as one vehicle', () => {
    // total 0 means a legacy single-VIN load, or a load whose every vehicle was
    // released. At zero the clean branch would be vacuously true and print
    // "No condition exceptions recorded for 0 vehicles."
    expect(conditionClaimSentence(silent, { inspected: 0, total: 0 })).toBe(
      '1 vehicle not yet inspected.'
    );
    expect(conditionClaimSentence(silent, { inspected: 1, total: 0 })).toBe(
      '1 vehicle inspected but condition not stated.'
    );
    expect(conditionClaimSentence(attested(1), { inspected: 1, total: 0 })).toBe(
      'No condition exceptions recorded for 1 vehicle.'
    );
  });

  it('does not treat "a session exists" as "this vehicle was inspected"', () => {
    // `inspected` is the SERVER's count of signed vehicles, supplied by the
    // caller. A durable session is persisted by the first photo, one odometer
    // digit, or a single character of a note — none of which is an inspection.
    expect(conditionClaimSentence(silent, { inspected: 0, total: 1 })).toContain(
      'not yet inspected'
    );
  });

  it('never prints the clean claim off silence alone', () => {
    // The regression guard for the whole change: zero marks with zero
    // attestations must NEVER produce the clean sentence, at any coverage.
    for (const inspected of [0, 1, 2, 3]) {
      expect(
        conditionClaimSentence(silent, { inspected, total: 3 })
      ).not.toContain('No condition exceptions recorded');
    }
  });
});
