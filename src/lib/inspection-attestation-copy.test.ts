import { describe, expect, it } from "vitest";

import {
  NO_CONDITION_REPORT_SENTENCE,
  PENDING_COPY_MARKER,
  conditionStatement,
  deliveryAttestedSentence,
  pickupAttestedSentence,
  printableStatement,
} from "@/lib/inspection-attestation-copy";

const AT = "Aug 14, 2026, 9:04 AM";

describe("the four honest states of one phase's condition section", () => {
  it("prints nothing over a damage list — the list IS the record", () => {
    expect(
      conditionStatement({ phase: "Pickup", entryCount: 2, printedInstant: AT })
    ).toEqual({ kind: "entries" });
    expect(
      conditionStatement({ phase: "Delivery", entryCount: 1, printedInstant: null })
    ).toEqual({ kind: "entries" });
  });

  it("prints the ATTESTED sentence for a clean attested row — the copy has landed", () => {
    // The owner's copy landed 2026-08-16 (Ship.Cars-referenced wording), so an
    // attested row now prints its sentence instead of the pending-era neutral
    // downgrade.
    const pickup = conditionStatement({
      phase: "Pickup",
      entryCount: 0,
      printedInstant: AT,
    });
    expect(pickup.kind).toBe("attested");
    expect(pickup.kind === "attested" && pickup.sentence).toContain(AT);
    expect(pickup.kind === "attested" && pickup.sentence).not.toContain(
      PENDING_COPY_MARKER
    );
  });

  it("still refuses to print any sentence carrying the marker — the belt is permanent", () => {
    // Rows outlive builds: a fixture, a restored backup, or a hand-rolled
    // request can hand the renderer a marked draft long after every build gate
    // went green. Driven with a synthetic marked sentence because no shipped
    // builder produces one anymore.
    const marked = printableStatement(
      `[${PENDING_COPY_MARKER}] Draft wording that must never print — ${AT}.`
    );
    expect(marked.kind).toBe("unrecorded");
    expect(marked.kind !== "entries" && marked.sentence).toBe(
      NO_CONDITION_REPORT_SENTENCE
    );
  });

  it("will print the ATTESTED sentence the moment the marker is gone", () => {
    // The belt is not a permanent downgrade — it keys on the MARKER, so the
    // owner replacing the copy is the whole activation step. Proven through the
    // same code path with a marker-free sentence rather than by reading it.
    const statement = printableStatement(`Driver reported no damage — ${AT}.`);
    expect(statement.kind).toBe("attested");
    expect(statement.kind !== "entries" && statement.sentence).toContain(AT);
  });

  it("prints the UNRECORDED sentence for a legacy row, and it claims nothing", () => {
    const legacy = conditionStatement({
      phase: "Pickup",
      entryCount: 0,
      printedInstant: null,
    });
    expect(legacy).toEqual({
      kind: "unrecorded",
      sentence: NO_CONDITION_REPORT_SENTENCE,
    });
    // The defect this replaces: "No condition exceptions recorded." read as a
    // positive claim about the vehicle over a claim the driver never made.
    expect(NO_CONDITION_REPORT_SENTENCE).not.toMatch(/no (condition )?exception/i);
    expect(NO_CONDITION_REPORT_SENTENCE).not.toMatch(/no damage/i);
  });

  it("prints the LIMITATION for a phase that recorded chips and no exceptions", () => {
    // The owner's ruling made this a fourth honest state rather than a
    // degradation. The chips ARE a recorded report, so the neutral line would
    // deny a report that exists; and the server refuses to record an
    // attestation on this row, so there is no attested line to print either.
    for (const phase of ["Pickup", "Delivery"] as const) {
      const limited = conditionStatement({
        phase,
        entryCount: 0,
        printedInstant: null,
        recordedConditions: "Dark, Snow",
      });
      expect(limited.kind).toBe("limited");
      const sentence = limited.kind !== "entries" ? limited.sentence : "";
      // Names what was recorded…
      expect(sentence).toContain("Dark, Snow");
      // …claims nothing about the vehicle, in either direction…
      expect(sentence).not.toMatch(/no damage|undamaged|clean condition was|damaged/i);
      expect(sentence).toContain("No clean-condition claim was made");
      // …names no actor, because one row spans both phases and the delivery
      // author is not the driver…
      expect(sentence.toLowerCase()).not.toContain("driver");
      expect(sentence.toLowerCase()).not.toContain("consignee");
      // …and carries no pending marker: it authors no legal claim.
      expect(sentence).not.toContain(PENDING_COPY_MARKER);
    }
  });

  it("lets the limitation WIN over an attestation that should not exist", () => {
    // The server nulls the attestation whenever the conditions column is
    // non-empty, so this pair is unwritable through the app. A restored backup
    // or a hand-rolled request could still produce it, and then the limitation
    // is the fact that must survive: the clean claim is the dangerous half.
    const both = conditionStatement({
      phase: "Pickup",
      entryCount: 0,
      printedInstant: "Aug 16, 2026, 9:00 AM",
      recordedConditions: "Rain",
    });
    expect(both.kind).toBe("limited");
    expect(both.kind !== "entries" && both.sentence).toContain("Rain");
  });

  it("keeps EXCEPTIONS ahead of the limitation — the list is the record", () => {
    // A phase with damage rows prints the numbered list, chips or no chips.
    expect(
      conditionStatement({
        phase: "Pickup",
        entryCount: 2,
        printedInstant: null,
        recordedConditions: "Snow",
      })
    ).toEqual({ kind: "entries" });
  });

  it("treats a blank or absent conditions list as no limitation at all", () => {
    // The caller formats this string, and "" / whitespace is what an empty
    // chip set formats to if anyone changes that helper. A truthy-empty value
    // would print "An inspection limitation was recorded ()" on clean paper.
    for (const recordedConditions of ["", "   ", null, undefined]) {
      expect(
        conditionStatement({
          phase: "Pickup",
          entryCount: 0,
          printedInstant: null,
          recordedConditions,
        })
      ).toEqual({ kind: "unrecorded", sentence: NO_CONDITION_REPORT_SENTENCE });
    }
  });

  it("degrades to the neutral line for a phase with no chips and no claim", () => {
    // The tail of §18 item 10, asserted rather than assumed. `signPickup` /
    // `signDelivery` write NULL to the attestation column when the phase
    // recorded a condition chip; `inspection-document.tsx` turns that null into
    // `printedInstant: null` (`attestedAt ? fmtDateTime(attestedAt) : null`),
    // and this is the branch that null lands in. So the paperwork for a car
    // inspected in the snow reports the ABSENCE of a condition report — it does
    // not claim the car was clean, and it does not claim it was damaged.
    //
    // Both phases, because `DamageEntries` renders twice and a phase-selected
    // sentence is exactly the kind of thing that gets right for one column.
    for (const phase of ["Pickup", "Delivery"] as const) {
      const suppressed = conditionStatement({
        phase,
        entryCount: 0,
        printedInstant: null,
      });
      expect(suppressed).toEqual({
        kind: "unrecorded",
        sentence: NO_CONDITION_REPORT_SENTENCE,
      });
      // The whole point of the degradation: nothing on the page asserts the
      // vehicle was undamaged.
      expect(suppressed.kind !== "entries" && suppressed.sentence).not.toMatch(
        /no damage|undamaged|clean/i
      );
    }
  });

  it("gives the two phases DIFFERENT sentences, and only origin names an actor", () => {
    const pickup = pickupAttestedSentence(AT);
    const delivery = deliveryAttestedSentence(AT);
    expect(pickup).not.toBe(delivery);
    // The delivery token is the consignee's credential while the driver's app
    // also holds one, so the row cannot identify the delivery author. A claim
    // naming the wrong party is the first thing impeached, and impeaching it
    // discredits the origin sentence alongside it.
    expect(delivery.toLowerCase()).not.toContain("driver");
    expect(pickup.toLowerCase()).toContain("driver");
    // Same component renders both, so the wiring must select by phase. With the
    // marker gone, both sentences now pass the belt as DISTINCT attested
    // statements — the pending-era collapse to one neutral line is over.
    const printedPickup = printableStatement(pickupAttestedSentence(AT));
    const printedDelivery = printableStatement(deliveryAttestedSentence(AT));
    expect(printedPickup.kind).toBe("attested");
    expect(printedDelivery.kind).toBe("attested");
    expect(printedPickup).not.toEqual(printedDelivery);
  });
});

describe("the placeholder marker can never reach a printed page", () => {
  it("keeps EVERY state marker-free, attested included", () => {
    // THE SHIPPABILITY ARGUMENT, pinned — and it is a chain of three now, not
    // the single link this test used to claim.
    //   1. `conditionNoDamageAt` is written only by the sign route, and only for
    //      a client that declared `conditionCapture=v2`; an undeclared client's
    //      instant is discarded rather than stored.
    //   2. The only declaring client is the mobile binary, which cannot be built
    //      while the release guard is red.
    //   3. And if a row exists anyway — a hand-rolled request against a future
    //      client, a fixture, a restored backup — the render-time belt below
    //      still refuses to print the placeholder. Rows outlive builds, so link
    //      3 is the one that does not depend on anybody's process.
    for (const phase of ["Pickup", "Delivery"] as const) {
      for (const printedInstant of [null, AT]) {
        for (const entryCount of [0, 1, 5]) {
          const statement = conditionStatement({ phase, entryCount, printedInstant });
          const printed = statement.kind === "entries" ? "" : statement.sentence;
          expect(printed).not.toContain(PENDING_COPY_MARKER);
        }
      }
      // A row WITH marks never prints a sentence at all, attested or not.
      expect(
        conditionStatement({ phase, entryCount: 3, printedInstant: AT })
      ).toEqual({ kind: "entries" });
    }
  });

  it("the landed sentences are marker-free and the belt token is unchanged", () => {
    // The inverse of the pending-era pin. The sentences must never carry the
    // marker again, and the belt must keep recognizing the SAME token value
    // every marked row ever written carries — the const is assembled in source
    // (so the raw-scan release guard passes) but its VALUE is the canonical
    // spelling, asserted here so a refactor cannot silently change what the
    // belt keys on.
    expect(pickupAttestedSentence(AT)).not.toContain(PENDING_COPY_MARKER);
    expect(deliveryAttestedSentence(AT)).not.toContain(PENDING_COPY_MARKER);
    expect(PENDING_COPY_MARKER).toBe(["OWNER", "COPY", "PENDING"].join("_"));
    // The claims themselves, pinned: origin names the driver as assessor;
    // delivery claims only the delivery-phase record ("new") and no actor.
    expect(pickupAttestedSentence(AT)).toContain("Driver's assessment at origin");
    expect(deliveryAttestedSentence(AT)).toContain("No new damage or exceptions");
  });
});
