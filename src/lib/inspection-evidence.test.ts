import { describe, it, expect, vi } from "vitest";
import type { Db } from "./inspection";

import {
  addInspectionPhoto,
  addInspectionDamage,
  isPhaseSignedError,
} from "./inspection";
import { INSPECTION_DAMAGE_CAP, INSPECTION_PHOTO_CAP } from "./inspection-shared";
import { draftRow, fakeTx, INSP, ORG } from "./inspection-test-helpers";

// ── addInspectionPhoto — cap + phase-signed guard ──────────────────────────

describe("addInspectionPhoto — 30/phase cap and pre-sign guard", () => {
  const file = { fileKey: "documents/inspections/org_a/2026/07/p.jpg", caption: "front" };

  it("adds under the cap while the phase is unsigned", async () => {
    const tx = fakeTx(draftRow(), { photoCount: INSPECTION_PHOTO_CAP - 1 });
    const res = await addInspectionPhoto(ORG, INSP, "Pickup", file, tx);
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.photo).toMatchObject({ phase: "Pickup", fileKey: file.fileKey });
  });

  it("rejects at the cap (server-enforced, not just the UI badge)", async () => {
    const tx = fakeTx(draftRow(), { photoCount: INSPECTION_PHOTO_CAP });
    expect(await addInspectionPhoto(ORG, INSP, "Pickup", file, tx)).toEqual({
      ok: false,
      reason: "cap",
    });
    expect(tx.inspectionPhoto.create).not.toHaveBeenCalled();
  });

  it("rejects a pickup photo after pickup is signed (conflict)", async () => {
    const tx = fakeTx(draftRow("PickupSigned"), { photoCount: 0 });
    expect(await addInspectionPhoto(ORG, INSP, "Pickup", file, tx)).toEqual({
      ok: false,
      reason: "conflict",
    });
  });

  it("still accepts a DELIVERY photo after pickup is signed", async () => {
    const tx = fakeTx(draftRow("PickupSigned"), { photoCount: 0 });
    const res = await addInspectionPhoto(ORG, INSP, "Delivery", file, tx);
    expect(res.ok).toBe(true);
  });

  it("rejects for a missing inspection (conflict)", async () => {
    const tx = {
      loadInspection: { findFirst: vi.fn(async () => null) },
      inspectionPhoto: { count: vi.fn(), create: vi.fn() },
    } as unknown as Db;
    expect(await addInspectionPhoto(ORG, INSP, "Pickup", file, tx)).toEqual({
      ok: false,
      reason: "conflict",
    });
  });

  it("replays one stable native photo mutation without counting or inserting again", async () => {
    const existingPhoto = {
      id: "photo_existing",
      orgId: ORG,
      inspectionId: INSP,
      phase: "Pickup",
      fileKey: file.fileKey,
      filename: "front.jpg",
      caption: "front",
      angle: "front",
      damageId: null,
      clientMutationId: "photo-request-1",
      createdAt: new Date(),
    };
    const tx = fakeTx(draftRow("PickupSigned"), { existingPhoto });
    expect(
      await addInspectionPhoto(
        ORG,
        INSP,
        "Pickup",
        { ...file, angle: "front", clientMutationId: "photo-request-1" },
        tx
      )
    ).toEqual({ ok: true, photo: existingPhoto, replayed: true });
    expect(tx.inspectionPhoto.count).not.toHaveBeenCalled();
    expect(tx.inspectionPhoto.create).not.toHaveBeenCalled();
  });

  it("rejects reuse of a native photo mutation ID for another angle", async () => {
    const tx = fakeTx(draftRow(), {
      existingPhoto: {
        id: "photo_existing",
        angle: "front",
        damageId: null,
      },
    });
    expect(
      await addInspectionPhoto(
        ORG,
        INSP,
        "Pickup",
        { ...file, angle: "rear", clientMutationId: "photo-request-1" },
        tx
      )
    ).toEqual({ ok: false, reason: "idempotency_collision" });
  });

  it("THROWS PhaseSignedError when a sign lands between the guard read and the insert (F9)", async () => {
    // The guard read sees Draft (signable), but a concurrent sign flips the row
    // to PickupSigned the instant the photo is inserted — the post-insert re-read
    // must throw so the tx rolls back and the orphaned evidence is undone.
    const tx = fakeTx(draftRow(), { photoCount: 0, signAfterInsert: "PickupSigned" });
    await expect(addInspectionPhoto(ORG, INSP, "Pickup", file, tx)).rejects.toSatisfy(
      isPhaseSignedError
    );
    expect(tx.inspectionPhoto.create).toHaveBeenCalledTimes(1); // insert happened, then rolled back
  });
});

// ── addInspectionDamage — cap + pre-sign guard + post-insert integrity ─────

describe("addInspectionDamage — 100/phase cap and pre/post-sign guards (F9)", () => {
  const entry = { code: "S", area: "left front door", note: "deep" };

  it("adds under the cap while the phase is unsigned", async () => {
    const tx = fakeTx(draftRow(), { damageCount: INSPECTION_DAMAGE_CAP - 1 });
    const res = await addInspectionDamage(ORG, INSP, "Pickup", entry, tx);
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.damage).toMatchObject({ code: "S", area: "left front door" });
  });

  it("rejects at the 100/phase cap (server-enforced)", async () => {
    const tx = fakeTx(draftRow(), { damageCount: INSPECTION_DAMAGE_CAP });
    expect(await addInspectionDamage(ORG, INSP, "Pickup", entry, tx)).toEqual({
      ok: false,
      reason: "cap",
    });
    expect(tx.inspectionDamage.create).not.toHaveBeenCalled();
  });

  it("rejects a pickup damage after pickup is signed (conflict, pre-check)", async () => {
    const tx = fakeTx(draftRow("PickupSigned"), { damageCount: 0 });
    expect(await addInspectionDamage(ORG, INSP, "Pickup", entry, tx)).toEqual({
      ok: false,
      reason: "conflict",
    });
  });

  it("still accepts a DELIVERY damage after pickup is signed", async () => {
    const tx = fakeTx(draftRow("PickupSigned"), { damageCount: 0 });
    const res = await addInspectionDamage(ORG, INSP, "Delivery", entry, tx);
    expect(res.ok).toBe(true);
  });

  it("THROWS PhaseSignedError on a sign racing the insert (F9)", async () => {
    const tx = fakeTx(draftRow(), { damageCount: 0, signAfterInsert: "PickupSigned" });
    await expect(addInspectionDamage(ORG, INSP, "Pickup", entry, tx)).rejects.toSatisfy(
      isPhaseSignedError
    );
    expect(tx.inspectionDamage.create).toHaveBeenCalledTimes(1);
  });

  it("rejects for a missing inspection (conflict)", async () => {
    const tx = {
      // The order lock runs before every guard read now. A hand-rolled double
      // that omits it throws rather than silently skipping the lock — C-33 in
      // its loud form, which is the one worth having.
      $queryRaw: vi.fn(async () => []),
      loadInspection: { findFirst: vi.fn(async () => null) },
      inspectionDamage: { count: vi.fn(), create: vi.fn() },
    } as unknown as Db;
    expect(await addInspectionDamage(ORG, INSP, "Pickup", entry, tx)).toEqual({
      ok: false,
      reason: "conflict",
    });
  });

  // S4 — car-frame marker placement (view/x/y). Additive/optional: persisted
  // when supplied, and null when omitted (list-only entries stay valid).
  it("persists view/x/y when the entry carries a frame marker", async () => {
    const tx = fakeTx(draftRow(), { damageCount: 0 });
    const withMarker = { ...entry, view: "left", x: 0.42, y: 0.77 };
    const res = await addInspectionDamage(ORG, INSP, "Pickup", withMarker, tx);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.damage).toMatchObject({ code: "S", view: "left", x: 0.42, y: 0.77 });
    }
    expect(tx.inspectionDamage.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ view: "left", x: 0.42, y: 0.77 }) })
    );
  });

  it("defaults view/x/y to null on a list-only entry (no marker)", async () => {
    const tx = fakeTx(draftRow(), { damageCount: 0 });
    const res = await addInspectionDamage(ORG, INSP, "Pickup", entry, tx);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.damage.view).toBeNull();
      expect(res.damage.x).toBeNull();
      expect(res.damage.y).toBeNull();
    }
  });

  it("replays one stable native damage mutation without inserting again", async () => {
    const existingDamage = {
      id: "damage_existing",
      code: "S",
      area: "left front door",
      note: "deep",
      view: null,
      x: null,
      y: null,
      anchorPhotoId: null,
    };
    const tx = fakeTx(draftRow("PickupSigned"), { existingDamage });
    expect(
      await addInspectionDamage(
        ORG,
        INSP,
        "Pickup",
        { ...entry, clientMutationId: "damage-request-1" },
        tx
      )
    ).toEqual({ ok: true, damage: existingDamage, replayed: true });
    expect(tx.inspectionDamage.count).not.toHaveBeenCalled();
    expect(tx.inspectionDamage.create).not.toHaveBeenCalled();
  });

  it("rejects reuse of a native damage mutation ID for another payload", async () => {
    const tx = fakeTx(draftRow(), {
      existingDamage: {
        id: "damage_existing",
        code: "D",
        area: null,
        note: null,
        view: null,
        x: null,
        y: null,
        anchorPhotoId: null,
      },
    });
    expect(
      await addInspectionDamage(
        ORG,
        INSP,
        "Pickup",
        { ...entry, clientMutationId: "damage-request-1" },
        tx
      )
    ).toEqual({ ok: false, reason: "idempotency_collision" });
  });
});

// ── Condition capture (§7) — the two link columns ──────────────────────────
//
// Both links are client-named SERVER ids. Row scope is not pointer scope: the
// token proves which inspection+phase the caller may write, and it has to be
// re-checked against the id the caller names, not just the row it lands on.

describe("addInspectionDamage — the context-photo anchor is re-scoped", () => {
  const entry = { code: "S", area: "Left front door" };
  const inScopePhoto = { id: "photo_mine", orgId: ORG, inspectionId: INSP, phase: "Pickup" };
  const otherPhasePhoto = {
    id: "photo_theirs",
    orgId: ORG,
    inspectionId: INSP,
    phase: "Delivery",
  };

  it("persists an anchor that resolves inside the token's inspection and phase", async () => {
    const tx = fakeTx(draftRow(), { photos: [inScopePhoto, otherPhasePhoto] });
    const res = await addInspectionDamage(
      ORG,
      INSP,
      "Pickup",
      { ...entry, anchorPhotoId: "photo_mine" },
      tx
    );
    expect(res.ok).toBe(true);
    expect(tx.inspectionDamage.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ anchorPhotoId: "photo_mine" }),
      })
    );
  });

  it("refuses an anchor that belongs to the OTHER phase of the same inspection", async () => {
    const tx = fakeTx(draftRow(), { photos: [inScopePhoto, otherPhasePhoto] });
    expect(
      await addInspectionDamage(ORG, INSP, "Pickup", { ...entry, anchorPhotoId: "photo_theirs" }, tx)
    ).toEqual({ ok: false, reason: "conflict" });
    expect(tx.inspectionDamage.create).not.toHaveBeenCalled();
  });

  it("refuses an anchor id that resolves to nothing", async () => {
    const tx = fakeTx(draftRow(), { photos: [inScopePhoto] });
    expect(
      await addInspectionDamage(ORG, INSP, "Pickup", { ...entry, anchorPhotoId: "photo_guessed" }, tx)
    ).toEqual({ ok: false, reason: "conflict" });
    expect(tx.inspectionDamage.create).not.toHaveBeenCalled();
  });

  it("leaves an anchorless mark alone — no lookup, no refusal", async () => {
    const tx = fakeTx(draftRow(), { photos: [inScopePhoto] });
    const res = await addInspectionDamage(ORG, INSP, "Pickup", entry, tx);
    expect(res.ok).toBe(true);
    expect(tx.inspectionPhoto.findFirst).not.toHaveBeenCalled();
  });

  it("replays only when the anchor matches too", async () => {
    const replayed = {
      id: "damage_existing",
      code: "S",
      area: "Left front door",
      note: null,
      view: null,
      x: null,
      y: null,
      anchorPhotoId: "photo_mine",
    };
    const same = fakeTx(draftRow(), { existingDamage: replayed });
    expect(
      await addInspectionDamage(
        ORG,
        INSP,
        "Pickup",
        { ...entry, anchorPhotoId: "photo_mine", clientMutationId: "damage-request-1" },
        same
      )
    ).toEqual({ ok: true, damage: replayed, replayed: true });

    // Same mutation id, anchor resolved differently on the retry. Without
    // anchorPhotoId in the comparison this returns ok/replayed with the OLD
    // anchor and the client records a link to the wrong photo, silently.
    const drifted = fakeTx(draftRow(), { existingDamage: replayed });
    expect(
      await addInspectionDamage(
        ORG,
        INSP,
        "Pickup",
        { ...entry, anchorPhotoId: "photo_other", clientMutationId: "damage-request-1" },
        drifted
      )
    ).toEqual({ ok: false, reason: "idempotency_collision" });
  });

  it("replays when the SERVER cleared the anchor after the write landed", async () => {
    // The one tolerance, and the reason for it: the mark was written, its ACK
    // was lost, and the anchor photo was then deleted through the web capture
    // page — which nulls this column by design. The honest retry sends the
    // anchor it still remembers and would otherwise fail the comparison on a
    // column the server itself cleared. That 409 classifies as `blocked`, which
    // is terminal for the life of the install: the mark exists, the client can
    // never learn its id, and a queued delete for it stalls every later command
    // including the signature.
    const cleared = {
      id: "damage_existing",
      code: "S",
      area: "Left front door",
      note: null,
      view: null,
      x: null,
      y: null,
      anchorPhotoId: null,
    };
    const tx = fakeTx(draftRow(), { existingDamage: cleared });
    // Echoes the row as it actually is, so its null link tells the client the
    // truth rather than confirming a link that no longer exists.
    expect(
      await addInspectionDamage(
        ORG,
        INSP,
        "Pickup",
        { ...entry, anchorPhotoId: "photo_mine", clientMutationId: "damage-request-1" },
        tx
      )
    ).toEqual({ ok: true, damage: cleared, replayed: true });
  });
});

describe("addInspectionPhoto — the close-up's mark is re-scoped", () => {
  const file = { fileKey: "documents/inspections/org_a/2026/07/closeup.jpg" };
  const inScopeMark = { id: "damage_mine", orgId: ORG, inspectionId: INSP, phase: "Pickup" };
  const otherPhaseMark = {
    id: "damage_theirs",
    orgId: ORG,
    inspectionId: INSP,
    phase: "Delivery",
  };

  it("persists a mark that resolves inside the token's inspection and phase", async () => {
    const tx = fakeTx(draftRow(), { damages: [inScopeMark, otherPhaseMark] });
    const res = await addInspectionPhoto(
      ORG,
      INSP,
      "Pickup",
      { ...file, angle: null, damageId: "damage_mine" },
      tx
    );
    expect(res.ok).toBe(true);
    expect(tx.inspectionPhoto.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ damageId: "damage_mine" }) })
    );
  });

  it("refuses a mark from the other phase", async () => {
    const tx = fakeTx(draftRow(), { damages: [inScopeMark, otherPhaseMark] });
    expect(
      await addInspectionPhoto(
        ORG,
        INSP,
        "Pickup",
        { ...file, angle: null, damageId: "damage_theirs" },
        tx
      )
    ).toEqual({ ok: false, reason: "conflict" });
    expect(tx.inspectionPhoto.create).not.toHaveBeenCalled();
  });

  it("replays only when the close-up link matches too", async () => {
    const replayed = {
      id: "photo_existing",
      angle: null,
      damageId: "damage_mine",
    };
    const drifted = fakeTx(draftRow(), { existingPhoto: replayed });
    expect(
      await addInspectionPhoto(
        ORG,
        INSP,
        "Pickup",
        { ...file, angle: null, damageId: "damage_other", clientMutationId: "photo-request-1" },
        drifted
      )
    ).toEqual({ ok: false, reason: "idempotency_collision" });
  });
});

// ── The order lock: what actually makes the coherence rule true ────────────

describe("addInspectionDamage takes the SIGN path's order lock, first", () => {
  const entry = { code: "S", area: "left front door" };

  it("locks the Order BEFORE every guard read", async () => {
    // Not tidiness. `signPickup` reads `inspectionDamage.count` and writes
    // `pickupConditionNoDamageAt` in two separate statements; under READ
    // COMMITTED an insert committing between them leaves a mark AND a non-null
    // clean claim on the same row. The schema comment promises those cannot
    // coexist, and this lock is the entire mechanism behind that promise.
    //
    // `assertPhaseStillSignable` does NOT close it: that detects a sign which
    // COMMITTED, and the losing interleaving is one that has not committed yet.
    const tx = fakeTx(draftRow());
    await addInspectionDamage(ORG, INSP, "Pickup", entry, tx);
    expect(tx.$queryRaw).toHaveBeenCalled();
    const lockedAt = tx.$queryRaw.mock.invocationCallOrder[0];
    expect(lockedAt).toBeLessThan(
      tx.loadInspection.findFirst.mock.invocationCallOrder[0]
    );
    expect(lockedAt).toBeLessThan(
      tx.inspectionDamage.count.mock.invocationCallOrder[0]
    );
    expect(lockedAt).toBeLessThan(
      tx.inspectionDamage.create.mock.invocationCallOrder[0]
    );
  });

  it("locks before the IDEMPOTENCY advisory lock too, so the order is fixed", async () => {
    // Two locks on one path means an ORDER, and one order is what keeps two
    // writers from taking them in opposite sequences. The sign transition takes
    // only the first of the two, so it can never be the other half of a
    // deadlock.
    const tx = fakeTx(draftRow());
    await addInspectionDamage(
      ORG,
      INSP,
      "Pickup",
      { ...entry, clientMutationId: "damage-1" },
      tx
    );
    // $queryRaw carries the order lock; $executeRaw carries the advisory lock.
    expect(tx.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(
      tx.$executeRaw.mock.invocationCallOrder[0]
    );
  });

  it("still refuses a signed phase, and refuses it the same way", async () => {
    // The lock is additive: every existing outcome is untouched.
    expect(
      await addInspectionDamage(ORG, INSP, "Pickup", entry, fakeTx(draftRow("PickupSigned")))
    ).toEqual({ ok: false, reason: "conflict" });
  });

  it("leaves the PHOTO path unlocked, deliberately", async () => {
    // A photo does not change the answer to "does this phase have condition
    // marks", so it is not part of the invariant — and serializing eight
    // uploads per vehicle on the load's Order row would be a real throughput
    // cost for no correctness gain.
    const tx = fakeTx(draftRow());
    await addInspectionPhoto(
      ORG,
      INSP,
      "Pickup",
      { fileKey: "documents/inspections/org_a/2026/08/p.jpg" },
      tx
    );
    expect(tx.$queryRaw).not.toHaveBeenCalled();
  });
});
