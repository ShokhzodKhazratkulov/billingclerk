import { afterEach, beforeEach, describe, it, expect, vi } from "vitest";

import {
  attestationAuditFragment,
  clampAttestation,
  deliveryAttestationFloor,
  signPickup,
  signDelivery,
} from "./inspection";
import { draftRow, fakeTx, INSP, ORG } from "./inspection-test-helpers";

/**
 * The condition ATTESTATION half of the inspection transitions.
 *
 * Split out of `inspection.test.ts`, which crossed the 600-LOC ratchet when the
 * visibility rule (§18 item 10, defect class C-39) added its cases. Split by
 * SUBJECT, not by size: everything here is about one column pair —
 * `pickupConditionNoDamageAt` / `deliveryConditionNoDamageAt` — what may be
 * written to it, what forces it to null, and what the audit row says about the
 * difference. `inspection.test.ts` keeps the transition table itself.
 *
 * The fixtures are the SAME module (`inspection-test-helpers.ts`), so unlike the
 * mobile `condition-attestation.test.ts` split this one duplicates no `vi.mock`
 * preamble and no fake tx — only the import line.
 */

describe("clampAttestation — a device clock is not evidence", () => {
  const createdAt = new Date("2026-08-16T08:00:00.000Z");
  const now = new Date("2026-08-16T17:00:00.000Z");

  it("keeps a claim that is inside [createdAt, now] verbatim", () => {
    // The offline driver's real moment. Attesting at 09:00 in a concrete garage
    // and syncing at 17:00 must NOT print "inspected at 17:00" on a legal
    // document — that is a proxy read as proof (C-31).
    const claimed = "2026-08-16T09:00:00.000Z";
    expect(clampAttestation(claimed, createdAt, now)?.toISOString()).toBe(claimed);
  });

  it("replaces a FUTURE claim with the server instant", () => {
    expect(
      clampAttestation("2027-01-01T00:00:00.000Z", createdAt, now)?.toISOString()
    ).toBe(now.toISOString());
  });

  it("replaces a claim BEFORE the inspection existed with the server instant", () => {
    expect(
      clampAttestation("2020-01-01T00:00:00.000Z", createdAt, now)?.toISOString()
    ).toBe(now.toISOString());
  });

  it("replaces an unparseable claim with the server instant, never null", () => {
    // The tap happened — the field's presence IS the assertion — and only the
    // instant is untrustworthy. Discarding the whole attestation would refuse a
    // driver whose clock is wrong, and the raw claim is in the audit row.
    expect(clampAttestation("not-a-date", createdAt, now)?.toISOString()).toBe(
      now.toISOString()
    );
    expect(clampAttestation("", createdAt, now)?.toISOString()).toBe(
      now.toISOString()
    );
  });

  it("invents nothing when the client claimed nothing", () => {
    expect(clampAttestation(null, createdAt, now)).toBeNull();
    expect(clampAttestation(undefined, createdAt, now)).toBeNull();
  });

  it("still bounds the future when createdAt is unknown", () => {
    expect(clampAttestation("2027-01-01T00:00:00.000Z", undefined, now)?.toISOString()).toBe(
      now.toISOString()
    );
    expect(clampAttestation("2020-01-01T00:00:00.000Z", undefined, now)?.toISOString()).toBe(
      "2020-01-01T00:00:00.000Z"
    );
  });
});

/**
 * Date ONLY. `clampAttestation` bounds the claim by `new Date()`, so a fixture
 * instant that is merely "a date in 2026" is in the future for most of the day
 * the suite runs and every claim silently takes the clamp branch — the test
 * would then pass while asserting nothing about the in-range path. Faking the
 * timer queue as well would stall the awaited fake tx.
 */
function freezeClock() {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-08-18T00:00:00.000Z"));
  });
  afterEach(() => {
    vi.useRealTimers();
  });
}

describe("signPickup — the attestation is recorded, and coherent by construction", () => {
  freezeClock();
  const input = {
    consignorName: "Jane Shipper",
    consignorSignatureKey: "documents/inspections/org_a/2026/08/sig1.png",
    pickupDriverSignatureKey: "documents/inspections/org_a/2026/08/sig2.png",
  };

  it("writes the clamped instant when the phase has no marks", async () => {
    const row = draftRow();
    const claimed = "2026-08-16T09:00:00.000Z";
    expect(
      await signPickup(
        ORG,
        INSP,
        { ...input, conditionCapture: "v2", conditionNoDamageAt: claimed },
        fakeTx(row, { damageCount: 0 })
      )
    ).toEqual({ ok: true });
    expect((row.pickupConditionNoDamageAt as Date).toISOString()).toBe(claimed);
  });

  it("FORCES the column to null when the phase has marks, even with a claim", async () => {
    // The coherence rule, and it does not trust the client's clear to arrive.
    // `delete-damage` drains ahead of `sign-inspection`, and the device's clear
    // rides the same queue — so a mark and a clean claim could otherwise land
    // together on a signed document.
    const row = draftRow();
    expect(
      await signPickup(
        ORG,
        INSP,
        { ...input, conditionCapture: "v2", conditionNoDamageAt: "2026-08-16T09:00:00.000Z" },
        fakeTx(row, { damageCount: 1 })
      )
    ).toEqual({ ok: true });
    expect(row.pickupConditionNoDamageAt).toBeNull();
  });

  it("SIGNS a legacy client that declares nothing, and records null", async () => {
    // The server RECORDS and PRINTS; it does not refuse. An older TestFlight
    // binary and the web capture surface send neither field and must behave
    // exactly as they do today — a refusal they cannot satisfy is C-26.
    const row = draftRow();
    expect(await signPickup(ORG, INSP, input, fakeTx(row, { damageCount: 0 }))).toEqual({
      ok: true,
    });
    expect(row.status).toBe("PickupSigned");
    expect(row.pickupConditionNoDamageAt).toBeNull();
  });

  it("IGNORES an instant from a client that did not declare the contract", async () => {
    // §B.6 Layer 3, and it is not ceremony. This surface is token-authenticated
    // and session-less: without the capability check, anyone holding an
    // inspection link writes an affirmative "reported no damage" onto a signed
    // legal document with one extra multipart field and curl.
    const row = draftRow();
    expect(
      await signPickup(
        ORG,
        INSP,
        { ...input, conditionNoDamageAt: "2026-08-17T09:00:00.000Z" },
        fakeTx(row, { damageCount: 0 })
      )
    ).toEqual({ ok: true });
    // Signed, as always. The claim is discarded, not stored.
    expect(row.status).toBe("PickupSigned");
    expect(row.pickupConditionNoDamageAt).toBeNull();
  });

  it("ignores an instant from a client declaring the WRONG capability", async () => {
    const row = draftRow();
    await signPickup(
      ORG,
      INSP,
      {
        ...input,
        conditionCapture: "v1",
        conditionNoDamageAt: "2026-08-17T09:00:00.000Z",
      },
      fakeTx(row, { damageCount: 0 })
    );
    expect(row.pickupConditionNoDamageAt).toBeNull();
  });

  it("signs a v2 client with no marks and NO attestation (PR C does not refuse)", async () => {
    const row = draftRow();
    expect(
      await signPickup(
        ORG,
        INSP,
        { ...input, conditionCapture: "v2" },
        fakeTx(row, { damageCount: 0 })
      )
    ).toEqual({ ok: true });
    expect(row.pickupConditionNoDamageAt).toBeNull();
  });

  it("counts marks for the PICKUP phase only", async () => {
    // Reads the IDS now, not a count: the transition also applies the device's
    // declared removals, and the number this rule needs is what the phase holds
    // AFTER them. The phase scope is what this test has always been about and
    // is unchanged — one row spans both phases, so a delivery mark must never
    // veto a pickup claim.
    const tx = fakeTx(draftRow(), { damageCount: 0 });
    await signPickup(ORG, INSP, { ...input, conditionNoDamageAt: null }, tx);
    expect(tx.inspectionDamage.findMany).toHaveBeenCalledWith({
      where: { orgId: ORG, inspectionId: INSP, phase: "Pickup" },
      select: { id: true },
    });
  });

  it("FORCES the column to null when the phase recorded a visibility limitation", async () => {
    // §18 item 10, and the SERVER half of it. The device refuses the claim and
    // retracts it when a chip is ticked, but neither of those is evidence: the
    // chips ride `save-fields` and the attestation rides `sign-inspection`, and
    // this row is what an adjuster reads. A vehicle the driver said they could
    // not see cannot be certified undamaged beside that statement.
    for (const stored of ["Dark", "Rain", "Snow", "DirtyVehicle", "Dark,Snow"]) {
      const row: Record<string, unknown> = { ...draftRow(), pickupConditions: stored };
      expect(
        await signPickup(
          ORG,
          INSP,
          {
            ...input,
            conditionCapture: "v2",
            conditionNoDamageAt: "2026-08-16T09:00:00.000Z",
          },
          fakeTx(row, { damageCount: 0 })
        )
      ).toEqual({ ok: true });
      // SIGNED, always. The server records and prints; it never refuses the
      // signature — a driver who cannot sign at the customer's gate is C-26.
      expect(row.status).toBe("PickupSigned");
      expect(row.pickupConditionNoDamageAt).toBeNull();
    }
  });

  it("records the claim when the conditions column is empty or absent", async () => {
    // Both spellings a real row can hold: "" from a driver who ticked and then
    // unticked, and undefined from a row written before the column existed.
    // Treating either as a limitation would delete honest attestations wholesale.
    for (const stored of ["", null, undefined]) {
      const row: Record<string, unknown> = { ...draftRow(), pickupConditions: stored };
      await signPickup(
        ORG,
        INSP,
        {
          ...input,
          conditionCapture: "v2",
          conditionNoDamageAt: "2026-08-16T09:00:00.000Z",
        },
        fakeTx(row, { damageCount: 0 })
      );
      expect((row.pickupConditionNoDamageAt as Date).toISOString()).toBe(
        "2026-08-16T09:00:00.000Z"
      );
    }
  });

  it("reads the PICKUP conditions, never the delivery ones", async () => {
    // One LoadInspection row spans both phases. Reading the wrong column would
    // let a snowy delivery retroactively void an honest clean pickup.
    const row: Record<string, unknown> = {
      ...draftRow(),
      pickupConditions: "",
      deliveryConditions: "Snow",
    };
    await signPickup(
      ORG,
      INSP,
      { ...input, conditionCapture: "v2", conditionNoDamageAt: "2026-08-16T09:00:00.000Z" },
      fakeTx(row, { damageCount: 0 })
    );
    expect((row.pickupConditionNoDamageAt as Date).toISOString()).toBe(
      "2026-08-16T09:00:00.000Z"
    );
  });
});

describe("attestationAuditFragment — a nulled claim carries its reason", () => {
  it("pairs the raw claim with what the row actually kept", () => {
    expect(
      attestationAuditFragment({
        claimed: "2026-08-16T09:00:00.000Z",
        recorded: new Date("2026-08-16T09:00:00.000Z"),
        conditions: "",
      })
    ).toEqual({
      claimed: "2026-08-16T09:00:00.000Z",
      recorded: "2026-08-16T09:00:00.000Z",
    });
  });

  it("names the conditions that suppressed the claim", () => {
    // `claimed` set with `recorded: null` has two causes and the clamp is not
    // one of them — it never produces null. Without this field the visibility
    // rule and the marks rule are indistinguishable in the audit trail, which
    // is the one place an incident is reconstructed from.
    expect(
      attestationAuditFragment({
        claimed: "2026-08-16T09:00:00.000Z",
        recorded: null,
        conditions: "Dark,Snow",
      })
    ).toEqual({
      claimed: "2026-08-16T09:00:00.000Z",
      recorded: null,
      conditions: "Dark,Snow",
    });
  });

  it("OMITS the field when nothing was ticked, keeping the ordinary row unchanged", () => {
    // A key present on every row cannot be scanned for. This one appears only
    // on the rows it explains — and the marks-suppressed row keeps exactly the
    // shape this route wrote before the visibility rule existed.
    const marksSuppressed = attestationAuditFragment({
      claimed: "2026-08-16T09:00:00.000Z",
      recorded: null,
      conditions: null,
    });
    expect(marksSuppressed).toEqual({
      claimed: "2026-08-16T09:00:00.000Z",
      recorded: null,
    });
    expect("conditions" in marksSuppressed).toBe(false);
  });
});

describe("signDelivery — the attestation is per PHASE, on the same row", () => {
  freezeClock();
  const input = {
    consigneeName: "Bob Receiver",
    consigneeSignatureKey: "documents/inspections/org_a/2026/08/sig3.png",
  };

  it("writes the delivery column and leaves the pickup one alone", async () => {
    // One LoadInspection spans both phases. A single shared column would let a
    // clean pickup speak for a delivery nobody looked at.
    const row: Record<string, unknown> = {
      ...draftRow("PickupSigned"),
      pickupConditionNoDamageAt: new Date("2026-08-16T09:00:00.000Z"),
    };
    const claimed = "2026-08-17T14:00:00.000Z";
    expect(
      await signDelivery(
        ORG,
        INSP,
        { ...input, conditionCapture: "v2", conditionNoDamageAt: claimed },
        fakeTx(row, { damageCount: 0 })
      )
    ).toEqual({ ok: true });
    expect((row.deliveryConditionNoDamageAt as Date).toISOString()).toBe(claimed);
    expect((row.pickupConditionNoDamageAt as Date).toISOString()).toBe(
      "2026-08-16T09:00:00.000Z"
    );
  });

  it("REJECTS a delivery claim from the middle of the haul", async () => {
    // `createdAt` is stamped at PICKUP and one row spans both phases, so the
    // pickup-era floor would accept "no damage at delivery" from an instant on
    // the road — or from before the pickup signature — and print it verbatim.
    // An adjuster cross-checking that against ELD or GPS impeaches the whole
    // document, which is worse than carrying no instant at all.
    const row: Record<string, unknown> = {
      ...draftRow("PickupSigned"),
      pickupSignedAt: new Date("2026-08-16T12:00:00.000Z"),
    };
    await signDelivery(
      ORG,
      INSP,
      {
        ...input,
        conditionCapture: "v2",
        // After createdAt (08:00), BEFORE pickupSignedAt (12:00).
        conditionNoDamageAt: "2026-08-16T10:00:00.000Z",
      },
      fakeTx(row, { damageCount: 0 })
    );
    expect((row.deliveryConditionNoDamageAt as Date).toISOString()).toBe(
      "2026-08-18T00:00:00.000Z"
    );
  });

  it("keeps a delivery claim made after the pickup signature", async () => {
    const row: Record<string, unknown> = {
      ...draftRow("PickupSigned"),
      pickupSignedAt: new Date("2026-08-16T12:00:00.000Z"),
    };
    const claimed = "2026-08-17T14:00:00.000Z";
    await signDelivery(
      ORG,
      INSP,
      { ...input, conditionCapture: "v2", conditionNoDamageAt: claimed },
      fakeTx(row, { damageCount: 0 })
    );
    expect((row.deliveryConditionNoDamageAt as Date).toISOString()).toBe(claimed);
  });

  it("falls back to createdAt when the pickup was never signed", async () => {
    // A delivery-first legacy row. The floor must not become undefined and let
    // a 2019 instant through.
    expect(
      deliveryAttestationFloor(new Date("2026-08-16T08:00:00.000Z"), null)?.toISOString()
    ).toBe("2026-08-16T08:00:00.000Z");
    expect(
      deliveryAttestationFloor(
        new Date("2026-08-16T08:00:00.000Z"),
        new Date("2026-08-16T12:00:00.000Z")
      )?.toISOString()
    ).toBe("2026-08-16T12:00:00.000Z");
    // A pickup signature EARLIER than createdAt cannot happen, but taking the
    // max rather than "prefer pickupSignedAt" means it would not loosen the
    // bound if it ever did.
    expect(
      deliveryAttestationFloor(
        new Date("2026-08-16T12:00:00.000Z"),
        new Date("2026-08-16T08:00:00.000Z")
      )?.toISOString()
    ).toBe("2026-08-16T12:00:00.000Z");
  });

  it("ignores a delivery instant from an undeclared client", async () => {
    const row = draftRow("PickupSigned");
    await signDelivery(
      ORG,
      INSP,
      { ...input, conditionNoDamageAt: "2026-08-17T14:00:00.000Z" },
      fakeTx(row, { damageCount: 0 })
    );
    expect(row.deliveryConditionNoDamageAt).toBeNull();
  });

  it("counts marks for the DELIVERY phase only", async () => {
    // The pickup twin. See that test for why this reads ids rather than a count.
    const tx = fakeTx(draftRow("PickupSigned"), { damageCount: 0 });
    await signDelivery(ORG, INSP, input, tx);
    expect(tx.inspectionDamage.findMany).toHaveBeenCalledWith({
      where: { orgId: ORG, inspectionId: INSP, phase: "Delivery" },
      select: { id: true },
    });
  });

  it("forces null when the delivery phase has marks", async () => {
    const row = draftRow("PickupSigned");
    await signDelivery(
      ORG,
      INSP,
      { ...input, conditionNoDamageAt: "2026-08-17T14:00:00.000Z" },
      fakeTx(row, { damageCount: 2 })
    );
    expect(row.deliveryConditionNoDamageAt).toBeNull();
  });

  it("FORCES null when the DELIVERY phase recorded a visibility limitation", async () => {
    for (const stored of ["Dark", "Rain", "Snow", "DirtyVehicle", "Rain,DirtyVehicle"]) {
      const row: Record<string, unknown> = {
        ...draftRow("PickupSigned"),
        deliveryConditions: stored,
      };
      expect(
        await signDelivery(
          ORG,
          INSP,
          {
            ...input,
            conditionCapture: "v2",
            conditionNoDamageAt: "2026-08-17T14:00:00.000Z",
          },
          fakeTx(row, { damageCount: 0 })
        )
      ).toEqual({ ok: true });
      expect(row.status).toBe("Completed");
      expect(row.deliveryConditionNoDamageAt).toBeNull();
    }
  });

  it("reads the DELIVERY conditions, never the pickup ones", async () => {
    // The mirror of the pickup assertion, and the direction that actually
    // costs money: a snowy ORIGIN must not veto an honest clean delivery made
    // in daylight three days later.
    const row: Record<string, unknown> = {
      ...draftRow("PickupSigned"),
      pickupConditions: "Snow",
      deliveryConditions: "",
    };
    await signDelivery(
      ORG,
      INSP,
      { ...input, conditionCapture: "v2", conditionNoDamageAt: "2026-08-17T14:00:00.000Z" },
      fakeTx(row, { damageCount: 0 })
    );
    expect((row.deliveryConditionNoDamageAt as Date).toISOString()).toBe(
      "2026-08-17T14:00:00.000Z"
    );
  });
});
