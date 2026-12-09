import { beforeEach, describe, expect, it, vi } from "vitest";
import { PTI_TEST_PNG } from "@/lib/pti-image.fixture";

const mocks = vi.hoisted(() => ({
  findPtiReplay: vi.fn(),
  isStorageConfigured: vi.fn(),
  putDocument: vi.fn(),
  deleteDocument: vi.fn(),
  requireMobileContext: vi.fn(),
  submitPti: vi.fn(),
  withOrg: vi.fn(),
  findTemplate: vi.fn(),
  resolveEquipment: vi.fn(),
  observeWarning: vi.fn(),
  captureError: vi.fn(),
  getPtiSettings: vi.fn(),
  createDocumentKey: vi.fn(() => "documents/pti/org_1/2026/09/sig.png"),
  recoverPtiSubmit: vi.fn(async () => null),
}));

vi.mock("@/lib/pti-settings", () => ({ getPtiSettings: mocks.getPtiSettings }));
vi.mock("@/lib/pti-submit-recovery", () => ({ recoverPtiSubmit: mocks.recoverPtiSubmit }));

vi.mock("@/lib/mobile/context", () => ({
  requireMobileContext: mocks.requireMobileContext,
}));
vi.mock("@/lib/pti", () => ({
  findPtiReplay: mocks.findPtiReplay,
  submitPti: mocks.submitPti,
}));
vi.mock("@/lib/storage", () => ({
  createDocumentKey: mocks.createDocumentKey,
  isStorageConfigured: mocks.isStorageConfigured,
  putDocument: mocks.putDocument,
  deleteDocument: mocks.deleteDocument,
}));
vi.mock("@/lib/with-org", () => ({ withOrg: mocks.withOrg }));
vi.mock("@/lib/pti-equipment", () => ({
  resolveSelectedPtiEquipment: mocks.resolveEquipment,
}));
vi.mock("@/lib/observe", () => ({
  captureError: mocks.captureError,
  observeWarning: mocks.observeWarning,
}));

import { NextRequest } from "next/server";
import { POST } from "./route";

const actor = {
  userId: "user_1",
  email: "driver@example.com",
  orgId: "org_1",
  role: "driver",
  driverId: "driver_1",
};

const SECTIONS = [
  { key: "engine", label: "Engine", items: [{ key: "oil", label: "Oil", critical: false }] },
];

function request(
  clientMutationId = "pti-replay-1234",
  overrides: Record<string, string | File> = {}
) {
  const now = new Date();
  const form = new FormData();
  form.set("clientMutationId", clientMutationId);
  form.set("templateId", "template_1");
  form.set("type", "PreTrip");
  form.set("truckId", "truck_1");
  form.set("startedAt", new Date(now.getTime() - 60_000).toISOString());
  form.set("completedAt", now.toISOString());
  form.set("timeZone", "UTC");
  form.set(
    "items",
    JSON.stringify([
      { sectionKey: "engine", itemKey: "oil", result: "Pass" },
    ])
  );
  form.set(
    "signature",
    new File([PTI_TEST_PNG], "signature.png", {
      type: "image/png",
    })
  );
  for (const [key, value] of Object.entries(overrides)) {
    if (value === "") form.delete(key);
    else form.set(key, value);
  }
  return new NextRequest("https://example.com/api/mobile/v1/pti", {
    method: "POST",
    body: form,
  });
}

/** Read the refusal body as the mobile client does: `refusalReason()`
 *  (apps/mobile/src/lib/api-error.ts) reads `body.reason`, and null there is
 *  what made every PTI refusal terminal for the life of the install (C-72). */
async function refusal(response: Response) {
  const body = (await response.json()) as { error?: string; reason?: string };
  return { status: response.status, reason: body.reason, error: body.error };
}

describe("POST /api/mobile/v1/pti replay boundary", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireMobileContext.mockResolvedValue(actor);
    mocks.isStorageConfigured.mockReturnValue(false);
    mocks.withOrg.mockImplementation(
      async (_orgId: string, callback: (tx: object) => unknown) => callback({})
    );
  });

  it("returns an accepted offline replay before mutable preflight or storage", async () => {
    mocks.findPtiReplay.mockResolvedValue({
      kind: "replay",
      inspection: { id: "inspection_accepted" },
    });

    const response = await POST(request());

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      ok: true,
      replayed: true,
      inspection: { id: "inspection_accepted" },
    });
    expect(mocks.isStorageConfigured).not.toHaveBeenCalled();
    expect(mocks.putDocument).not.toHaveBeenCalled();
    expect(mocks.submitPti).not.toHaveBeenCalled();
  });

  it("does not expose a different driver's organization-level replay", async () => {
    mocks.findPtiReplay.mockResolvedValue({ kind: "conflict" });

    const response = await POST(request());

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toEqual({
      error: "This submission identifier was already used. Start a new inspection.",
      // NAMED, so the mobile client can tell this refusal from an unnamed one
      // it must treat as terminal (C-72).
      reason: "client_mutation_conflict",
    });
    expect(mocks.putDocument).not.toHaveBeenCalled();
  });
});

/**
 * ONE CASE PER NAMED REFUSAL.
 *
 * The assertion that matters in every one of them is `reason`: without it the
 * client cannot tell a refusal that clears from one that never will, and the
 * PTI outbox has no way to reconcile itself against the server (C-72,
 * D-2026-0908-32). The `error` sentences are asserted nowhere here on purpose
 * — they are unchanged by this work and belong to the copy, not the contract.
 */
describe("POST /api/mobile/v1/pti names every refusal", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getPtiSettings.mockResolvedValue({ requireDefectPhoto: true, invalidKeys: [] });
    mocks.requireMobileContext.mockResolvedValue(actor);
    mocks.isStorageConfigured.mockReturnValue(true);
    mocks.putDocument.mockResolvedValue("documents/pti/org_1/2026/09/sig.png");
    mocks.findPtiReplay.mockResolvedValue({ kind: "none" });
    mocks.findTemplate.mockResolvedValue({
      equipmentType: "CarHaulTruck",
      sections: SECTIONS,
    });
    mocks.resolveEquipment.mockResolvedValue({ equipmentType: "CarHaulTruck" });
    mocks.withOrg.mockImplementation(
      async (_orgId: string, callback: (tx: unknown) => unknown) =>
        callback({ ptiChecklistTemplate: { findFirst: mocks.findTemplate } })
    );
  });

  it("permission_denied when the role cannot submit a PTI", async () => {
    mocks.requireMobileContext.mockResolvedValue({ ...actor, role: "office" });
    expect(await refusal(await POST(request()))).toMatchObject({
      status: 403,
      reason: "permission_denied",
    });
  });

  it("invalid_input when the form fails the schema", async () => {
    expect(
      await refusal(await POST(request("pti-refusal-1234", { truckId: "" })))
    ).toMatchObject({ status: 400, reason: "invalid_input" });
  });

  it("signature_required, signature_invalid_type and signature_too_large", async () => {
    expect(
      await refusal(await POST(request("pti-refusal-1234", { signature: "" })))
    ).toMatchObject({ status: 400, reason: "signature_required" });

    const jpeg = new File([new Uint8Array([255, 216])], "s.jpg", { type: "image/jpeg" });
    expect(
      await refusal(await POST(request("pti-refusal-1234", { signature: jpeg })))
    ).toMatchObject({ status: 400, reason: "signature_invalid_type" });

    const huge = new File([new Uint8Array(2 * 1024 * 1024 + 1)], "s.png", {
      type: "image/png",
    });
    expect(
      await refusal(await POST(request("pti-refusal-1234", { signature: huge })))
    ).toMatchObject({ status: 400, reason: "signature_too_large" });
  });

  it("client_mutation_conflict on another driver's identifier", async () => {
    mocks.findPtiReplay.mockResolvedValue({ kind: "conflict" });
    expect(await refusal(await POST(request()))).toMatchObject({
      status: 409,
      reason: "client_mutation_conflict",
    });
  });

  it("invalid_shift_date when the shift day has left the accepted window", async () => {
    expect(
      await refusal(await POST(request("pti-refusal-1234", { shiftDate: "2020-01-01" })))
    ).toMatchObject({ status: 400, reason: "invalid_shift_date" });
  });

  it("template_not_found when the pinned checklist is gone", async () => {
    mocks.findTemplate.mockResolvedValue(null);
    expect(await refusal(await POST(request()))).toMatchObject({
      status: 404,
      reason: "template_not_found",
    });
  });

  it("equipment_not_assigned — the refusal the owner's phone actually took", async () => {
    mocks.resolveEquipment.mockResolvedValue(null);
    expect(await refusal(await POST(request()))).toMatchObject({
      status: 409,
      reason: "equipment_not_assigned",
    });
  });

  it("template_equipment_mismatch when the checklist is for other equipment", async () => {
    mocks.resolveEquipment.mockResolvedValue({ equipmentType: "HotshotTruck" });
    expect(await refusal(await POST(request()))).toMatchObject({
      status: 409,
      reason: "template_equipment_mismatch",
    });
  });

  it("invalid_items when the answers do not match the template", async () => {
    const response = await POST(
      request("pti-refusal-1234", {
        items: JSON.stringify([
          { sectionKey: "engine", itemKey: "not-a-real-item", result: "Pass" },
        ]),
      })
    );
    expect(await refusal(response)).toMatchObject({
      status: 400,
      reason: "invalid_items",
    });
  });

  it("storage_unconfigured before any signature is uploaded", async () => {
    mocks.isStorageConfigured.mockReturnValue(false);
    expect(await refusal(await POST(request()))).toMatchObject({
      status: 503,
      reason: "storage_unconfigured",
    });
    expect(mocks.putDocument).not.toHaveBeenCalled();
  });

  it("no_driver_profile from the in-transaction submit", async () => {
    mocks.submitPti.mockResolvedValue({ ok: false, reason: "no_driver_profile" });
    expect(await refusal(await POST(request()))).toMatchObject({
      status: 403,
      reason: "no_driver_profile",
    });
    // Every non-success submit result compensates the upload that already
    // landed — a refusal must not leave a second orphan signature per retry
    // (D-2026-0909-14). The route re-mints the key per request from a
    // randomUUID it does not control here, so assert on the mocked key.
    expect(mocks.deleteDocument).toHaveBeenCalledWith(
      "documents/pti/org_1/2026/09/sig.png"
    );
  });

  it("submit_failed on an unexpected error, so even the 500 is nameable", async () => {
    mocks.submitPti.mockRejectedValue(new Error("boom"));
    expect(await refusal(await POST(request()))).toMatchObject({
      status: 500,
      reason: "submit_failed",
    });
    // The transaction throwing after the upload landed must ALSO compensate
    // (D-2026-0909-14) — not only a clean ok:false refusal.
    expect(mocks.deleteDocument).toHaveBeenCalledWith(
      "documents/pti/org_1/2026/09/sig.png"
    );
  });

  it("a successful submit leaves the uploaded signature in place", async () => {
    mocks.submitPti.mockResolvedValue({
      ok: true,
      replayed: false,
      inspection: { id: "inspection_new" },
    });
    const response = await POST(request());
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      ok: true,
      replayed: false,
    });
    expect(mocks.deleteDocument).not.toHaveBeenCalled();
  });

  it("a replay discovered inside the transaction deletes THIS request's own upload and keeps the original", async () => {
    // Two concurrent submits of the same clientMutationId both pass the
    // route's pre-lock replay check (kind: "none"), both upload a signature,
    // then race for submitPti's advisory lock. The loser's own upload
    // (the key this request minted) must be deleted; the response still
    // carries the ORIGINAL inspection the winner created, not this request's.
    mocks.submitPti.mockResolvedValue({
      ok: true,
      replayed: true,
      inspection: { id: "inspection_original_winner" },
    });

    const response = await POST(request());

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      ok: true,
      replayed: true,
      inspection: { id: "inspection_original_winner" },
    });
    expect(mocks.deleteDocument).toHaveBeenCalledWith(
      "documents/pti/org_1/2026/09/sig.png"
    );
  });

  it("still returns the replay 200 when the compensating delete itself rejects", async () => {
    // `compensateSignatureUpload` is best-effort (D-2026-0909-14): the
    // response to the driver is decided by the submit outcome, never by
    // whether the orphan cleanup succeeded. R2 being unreachable for the
    // DELETE must not turn an already-successful replay into a 500.
    mocks.submitPti.mockResolvedValue({
      ok: true,
      replayed: true,
      inspection: { id: "inspection_original_winner" },
    });
    mocks.deleteDocument.mockRejectedValueOnce(new Error("R2 unreachable"));

    const response = await POST(request());

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      ok: true,
      replayed: true,
      inspection: { id: "inspection_original_winner" },
    });
    expect(mocks.captureError).toHaveBeenCalled();
  });
});
