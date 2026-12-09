import { describe, expect, it, vi } from "vitest";
import { submitPti } from "@/lib/pti";
import { ACTOR, ORG, baseInput, fakeTx } from "@/lib/pti-fake-tx.fixture";
import { ptiSubmitPhotosSchema, validatePtiSubmitEvidence } from "@/lib/pti-submit-evidence";

const failedItems = [
  { sectionKey: "engine", itemKey: "oil_level", result: "Fail" as const, note: "Leak", severity: "NeedsRepair" as const },
  { sectionKey: "brakes", itemKey: "chambers", result: "Fail" as const, note: "Leak", severity: "OutOfService" as const },
];
const photos = baseInput({ items: failedItems }).photos!;

describe("initial PTI evidence is an authoritative transaction rule", () => {
  it("requires a photo for EACH Fail when policy is missing (default ON)", async () => {
    const { tx, create } = fakeTx();
    const result = await submitPti(ACTOR, baseInput({ items: failedItems, photos: [photos[0]] }), tx);
    expect(result).toEqual({
      ok: false, reason: "photo_required",
      issues: ["Add a photo to each failed checklist item before submitting."],
      missingItems: [{ sectionKey: "brakes", itemKey: "chambers" }],
    });
    expect(create).not.toHaveBeenCalled();
    expect(tx.truck.updateMany).not.toHaveBeenCalled();
    expect(tx.orgConfig.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { orgId: ORG, key: { in: ["pti.requireDefectPhoto", "pti.policy"] } } }));
  });

  it("creates item-scoped photos atomically with the inspection, inheriting orgId", async () => {
    const { tx, create } = fakeTx();
    const result = await submitPti(ACTOR, baseInput({ items: failedItems, photos }), tx);
    expect(result.ok).toBe(true);
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ photos: { create: photos } }) }));
    const locks = vi.mocked(tx.$executeRaw).mock.calls.map((call) => call[1]);
    expect(locks[0]).toBe(`${ORG}:pti:cmid-abc12345`);
    expect(locks).toContain(`pti-settings:${ORG}`);
    const lockIndex = locks.indexOf(`pti-settings:${ORG}`);
    expect(vi.mocked(tx.$executeRaw).mock.invocationCallOrder[lockIndex]).toBeLessThan(vi.mocked(tx.orgConfig.findMany).mock.invocationCallOrder[0]);
  });

  it("allows old photo-less submissions when an administrator explicitly turns policy OFF", async () => {
    const { tx } = fakeTx({ requireDefectPhoto: false });
    expect((await submitPti(ACTOR, baseInput({ items: failedItems, photos: [] }), tx)).ok).toBe(true);
  });

  it("rejects photo item keys absent from the submitted checklist even with policy OFF", async () => {
    const { tx, create } = fakeTx({ requireDefectPhoto: false });
    const result = await submitPti(ACTOR, baseInput({ photos: [{ ...photos[0], itemKey: "other-truck" }] }), tx);
    expect(result).toMatchObject({ ok: false, reason: "invalid_photos" });
    expect(create).not.toHaveBeenCalled();
  });

  it("retains evidence after an answer changes from Fail to Pass or N/A", async () => {
    const { tx } = fakeTx();
    expect((await submitPti(ACTOR, baseInput({ photos }), tx)).ok).toBe(true);
  });

  it("returns an accepted replay before reading a changed policy", async () => {
    const { tx, create } = fakeTx();
    const created = await submitPti(ACTOR, baseInput({ items: failedItems, photos }), tx);
    expect(created.ok).toBe(true);
    const row = await create.mock.results[0].value;
    const replayTx = fakeTx({ replay: { ...row, driverId: ACTOR.driverId } }).tx;
    const replay = await submitPti(ACTOR, baseInput({ items: failedItems, photos: [] }), replayTx);
    expect(replay).toMatchObject({ ok: true, replayed: true });
    expect(replayTx.orgConfig.findMany).not.toHaveBeenCalled();
  });

  it("rejects reused photo mutation IDs at the core boundary", () => {
    expect(validatePtiSubmitEvidence(failedItems, [photos[0], { ...photos[1], clientMutationId: photos[0].clientMutationId }], true)).toMatchObject({ ok: false, reason: "invalid_photos" });
  });
});

describe("PTI initial photo manifest", () => {
  const entry = { sectionKey: "engine", itemKey: "oil_level", clientMutationId: "photo-id-1234", fileField: "photo_0" };
  it("refuses duplicate IDs, aliased file parts, unknown fields and client storage keys", () => {
    for (const value of [
      [entry, { ...entry, fileField: "photo_1" }],
      [entry, { ...entry, clientMutationId: "photo-id-5678" }],
      [{ ...entry, fileField: "signature" }],
      [{ ...entry, fileKey: "documents/pti/other_org/proof.png" }],
      [{ clientMutationId: "photo-id-1234", fileField: "photo_0" }],
    ]) expect(ptiSubmitPhotosSchema.safeParse(value).success).toBe(false);
  });
  it("bounds total count to the same 60-photo inspection cap as later uploads", () => {
    const entries = Array.from({ length: 61 }, (_, i) => ({ ...entry, fileField: `photo_${i}`, clientMutationId: `photo-mutation-${i}` }));
    expect(ptiSubmitPhotosSchema.safeParse(entries.slice(0, 60)).success).toBe(true);
    expect(ptiSubmitPhotosSchema.safeParse(entries).success).toBe(false);
  });
});
