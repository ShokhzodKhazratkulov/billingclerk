import { describe, expect, it } from "vitest";

/**
 * The signature and the removal, in ONE transaction (defect F6, class C-42).
 *
 * The race these suites pin, read from the source before a line was written:
 * a `delete-damage` the driver queued before signing takes one transient 5xx,
 * the sign barrier in `sync-contract.ts` deliberately excludes that command so
 * a stuck delete can never cost a signature, the sign posts with the mark still
 * in the database, and the delete's retry then meets the post-sign seal and
 * dies terminal. The signed bill of lading permanently carries a mark the
 * driver removed and neither signer saw.
 *
 * Split from inspection-attestation.test.ts by subject (600-LOC ratchet); both
 * drive the same fixtures from inspection-test-helpers.ts.
 */
import { signDelivery, signPickup } from "./inspection";
import { draftRow, fakeTx, INSP, ORG } from "./inspection-test-helpers";

const PICKUP = {
  consignorName: "Jane Shipper",
  consignorSignatureKey: "documents/inspections/org_a/2026/08/sig1.png",
  pickupDriverSignatureKey: "documents/inspections/org_a/2026/08/sig2.png",
  conditionCapture: "v2",
};

const DELIVERY = {
  consigneeName: "Bob Receiver",
  consigneeSignatureKey: "documents/inspections/org_a/2026/08/sig3.png",
  conditionCapture: "v2",
};

function declared(...ids: string[]) {
  return { declared: true as const, unreadable: false as const, ids };
}

describe("signPickup — the declared removals ride the signature", () => {
  it("DELETES the declared mark and signs in the same transaction", async () => {
    // The F6 repair. Before it, this mark stayed on the signed document
    // forever and the delete that was meant to remove it blocked terminally.
    const row = draftRow();
    const tx = fakeTx(row, { damages: [{ id: "m1", phase: "Pickup" }, { id: "m2", phase: "Pickup" }] });
    expect(
      await signPickup(
        ORG,
        INSP,
        { ...PICKUP, declaredRemovedMarks: declared("m1") },
        tx
      )
    ).toEqual({ ok: true, removedMarkIds: ["m1"] });
    expect(row.status).toBe("PickupSigned");
    expect(tx.deletedDamageIds).toEqual(["m1"]);
  });

  it("removes NOTHING when the transition did not fire", async () => {
    // The seal, from the other side. A phase somebody has already signed must
    // not lose marks to a replay or a lost race — that would be exactly the
    // post-sign mutation the whole surface exists to prevent. Ordering is the
    // mechanism: the removal runs only on `res.count === 1`.
    const row = draftRow("PickupSigned");
    const tx = fakeTx(row, { damages: [{ id: "m1", phase: "Pickup" }] });
    expect(
      await signPickup(
        ORG,
        INSP,
        { ...PICKUP, declaredRemovedMarks: declared("m1") },
        tx
      )
    ).toEqual({ ok: false, reason: "conflict" });
    expect(tx.deletedDamageIds).toEqual([]);
  });

  it("removes nothing for the WRONG ORG, and cannot reach another tenant's marks", async () => {
    const row = draftRow();
    const tx = fakeTx(row, { damages: [{ id: "m1", phase: "Pickup" }] });
    expect(
      await signPickup(
        "org_b",
        INSP,
        { ...PICKUP, declaredRemovedMarks: declared("m1") },
        tx
      )
    ).toEqual({ ok: false, reason: "conflict" });
    expect(tx.deletedDamageIds).toEqual([]);
  });

  it("SIGNS a declaration naming a mark the server no longer holds", async () => {
    // The delete landed and only its acknowledgement was lost. Its intent is
    // already satisfied, so refusing would strand a signature on a request
    // asking for a state the row is already in — and a refusal on this path is
    // terminal for the life of the install.
    const row = draftRow();
    const tx = fakeTx(row, { damages: [{ id: "m1", phase: "Pickup" }] });
    expect(
      await signPickup(
        ORG,
        INSP,
        { ...PICKUP, declaredRemovedMarks: declared("gone", "m1") },
        tx
      )
    ).toEqual({ ok: true, removedMarkIds: ["m1"] });
    expect(tx.deletedDamageIds).toEqual(["m1"]);
  });

  it("behaves EXACTLY as before for a client that declares nothing", async () => {
    // Every binary in the field, plus the web capture page. The result shape is
    // byte-identical too — no `removedMarkIds` key on an ordinary signature.
    const row = draftRow();
    const tx = fakeTx(row, { damages: [{ id: "m1", phase: "Pickup" }] });
    expect(await signPickup(ORG, INSP, PICKUP, tx)).toEqual({ ok: true });
    expect(tx.deletedDamageIds).toEqual([]);
    expect(row.status).toBe("PickupSigned");
  });

  it("degrades an UNREADABLE declaration to the legacy path and still signs", async () => {
    const row = draftRow();
    const tx = fakeTx(row, { damages: [{ id: "m1", phase: "Pickup" }] });
    expect(
      await signPickup(
        ORG,
        INSP,
        {
          ...PICKUP,
          declaredRemovedMarks: { declared: true, unreadable: true },
        },
        tx
      )
    ).toEqual({ ok: true });
    expect(tx.deletedDamageIds).toEqual([]);
    expect(row.status).toBe("PickupSigned");
  });
});

describe("the attestation belt reads the POST-reconciliation mark count", () => {
  it("KEEPS the clean claim of a driver who removed their mark and then attested", async () => {
    // The coherence case, and the one that decides whether this design is
    // honest. The device refuses `attestNoDamage` while a live mark exists, so
    // a declaration that retires every mark ALONGSIDE a claim means the driver
    // recorded a mark by mistake, removed it, and then reported no damage.
    //
    // Reading the PRE-reconciliation count here would null that claim and leave
    // a signed document carrying neither the mark nor the attestation — the
    // least truthful of the three possible records, produced from the most
    // honest sequence of driver actions.
    const row = draftRow();
    const tx = fakeTx(row, { damages: [{ id: "m1", phase: "Pickup" }] });
    expect(
      await signPickup(
        ORG,
        INSP,
        {
          ...PICKUP,
          conditionNoDamageAt: "2026-08-16T09:00:00.000Z",
          declaredRemovedMarks: declared("m1"),
        },
        tx
      )
    ).toEqual({ ok: true, removedMarkIds: ["m1"] });
    expect(row.pickupConditionNoDamageAt).toEqual(
      new Date("2026-08-16T09:00:00.000Z")
    );
    expect(tx.deletedDamageIds).toEqual(["m1"]);
  });

  it("NULLS the claim when a live mark survives the declaration", async () => {
    // The other direction, and it must not be weakened by reconciliation: a
    // mark that is still on the document and a clean claim cannot coexist. The
    // count is the SERVER's, so a mark this device never knew about — a
    // consignee's web-entered exception on the same phase — nulls it too.
    const row = draftRow();
    const tx = fakeTx(row, { damages: [{ id: "m1", phase: "Pickup" }, { id: "m2", phase: "Pickup" }] });
    expect(
      await signPickup(
        ORG,
        INSP,
        {
          ...PICKUP,
          conditionNoDamageAt: "2026-08-16T09:00:00.000Z",
          declaredRemovedMarks: declared("m1"),
        },
        tx
      )
    ).toEqual({ ok: true, removedMarkIds: ["m1"] });
    expect(row.pickupConditionNoDamageAt).toBeNull();
  });

  it("still nulls the claim for a mark an UNDECLARED client left standing", async () => {
    const row = draftRow();
    const tx = fakeTx(row, { damages: [{ id: "m1", phase: "Pickup" }] });
    await signPickup(
      ORG,
      INSP,
      { ...PICKUP, conditionNoDamageAt: "2026-08-16T09:00:00.000Z" },
      tx
    );
    expect(row.pickupConditionNoDamageAt).toBeNull();
  });

  it("keeps the visibility-limitation rule ahead of a reconciled-empty phase", async () => {
    // Removing every mark does not turn a phase the driver said they could not
    // see into a certifiable one. Both rules must hold at once.
    const row: Record<string, unknown> = { ...draftRow(), pickupConditions: "Dark" };
    const tx = fakeTx(row, { damages: [{ id: "m1", phase: "Pickup" }] });
    await signPickup(
      ORG,
      INSP,
      {
        ...PICKUP,
        conditionNoDamageAt: "2026-08-16T09:00:00.000Z",
        declaredRemovedMarks: declared("m1"),
      },
      tx
    );
    expect(row.pickupConditionNoDamageAt).toBeNull();
    expect(tx.deletedDamageIds).toEqual(["m1"]);
  });
});

describe("signDelivery — the pickup twin, on the delivery phase's own marks", () => {
  it("removes the declared delivery mark and completes", async () => {
    const row = draftRow("PickupSigned");
    const tx = fakeTx(row, { damages: [{ id: "d1", phase: "Delivery" }, { id: "d2", phase: "Delivery" }] });
    expect(
      await signDelivery(
        ORG,
        INSP,
        { ...DELIVERY, declaredRemovedMarks: declared("d1") },
        tx
      )
    ).toEqual({ ok: true, removedMarkIds: ["d1"] });
    expect(row.status).toBe("Completed");
    expect(tx.deletedDamageIds).toEqual(["d1"]);
  });

  it("keeps a delivery clean claim made after every delivery mark was retired", async () => {
    const row: Record<string, unknown> = {
      ...draftRow("PickupSigned"),
      pickupSignedAt: new Date("2026-08-16T08:30:00.000Z"),
    };
    const tx = fakeTx(row, { damages: [{ id: "d1", phase: "Delivery" }] });
    await signDelivery(
      ORG,
      INSP,
      {
        ...DELIVERY,
        conditionNoDamageAt: "2026-08-16T09:00:00.000Z",
        declaredRemovedMarks: declared("d1"),
      },
      tx
    );
    expect(row.deliveryConditionNoDamageAt).toEqual(
      new Date("2026-08-16T09:00:00.000Z")
    );
  });

  it("removes NOTHING when the delivery transition did not fire", async () => {
    const row = draftRow("Completed");
    const tx = fakeTx(row, { damages: [{ id: "d1", phase: "Delivery" }] });
    expect(
      await signDelivery(
        ORG,
        INSP,
        { ...DELIVERY, declaredRemovedMarks: declared("d1") },
        tx
      )
    ).toEqual({ ok: false, reason: "conflict" });
    expect(tx.deletedDamageIds).toEqual([]);
  });

  it("never reaches a PICKUP-phase mark, even when the delivery declaration names it", async () => {
    // The property the "pickup twin" describe block is named for. A pickup
    // mark and a delivery mark can share an id space (both are just
    // InspectionDamage rows), so the only thing standing between a delivery
    // sign and a pickup phase's evidence is the phase filter on the read AND
    // the delete — not the id itself. This drives a client that names the
    // PICKUP mark's id in a DELIVERY declaration (a replayed/stale/buggy
    // payload) and proves the pickup document keeps its evidence regardless.
    const row = draftRow("PickupSigned");
    const tx = fakeTx(row, {
      damages: [
        { id: "pickup_mark", phase: "Pickup" },
        { id: "d1", phase: "Delivery" },
      ],
    });
    expect(
      await signDelivery(
        ORG,
        INSP,
        { ...DELIVERY, declaredRemovedMarks: declared("pickup_mark", "d1") },
        tx
      )
    ).toEqual({ ok: true, removedMarkIds: ["d1"] });
    expect(row.status).toBe("Completed");
    // The genuine delivery mark is gone; the pickup mark was never touched.
    expect(tx.deletedDamageIds).toEqual(["d1"]);
    expect(tx.deletedDamageIds).not.toContain("pickup_mark");
  });
});
