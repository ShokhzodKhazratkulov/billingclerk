import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { PTI_TEST_JPEG as JPEG, PTI_TEST_PNG as PNG } from "@/lib/pti-image.fixture";

const mocks = vi.hoisted(() => ({
  replay: vi.fn(), settings: vi.fn(), submit: vi.fn(), put: vi.fn(), remove: vi.fn(), mint: vi.fn(),
  recover: vi.fn(), capture: vi.fn(),
}));
vi.mock("@/lib/mobile/context", () => ({ requireMobileContext: async () => ({ orgId: "org_evidence", driverId: "driver_1", userId: "user_1", role: "driver" }) }));
vi.mock("@/lib/pti", () => ({ findPtiReplay: mocks.replay, submitPti: mocks.submit }));
vi.mock("@/lib/pti-settings", () => ({ getPtiSettings: mocks.settings }));
vi.mock("@/lib/pti-submit-recovery", () => ({ recoverPtiSubmit: mocks.recover }));
vi.mock("@/lib/pti-equipment", () => ({ resolveSelectedPtiEquipment: async () => ({ equipmentType: "CarHaulTruck" }) }));
vi.mock("@/lib/storage", () => ({ isStorageConfigured: () => true, createDocumentKey: mocks.mint, putDocument: mocks.put, deleteDocument: mocks.remove }));
vi.mock("@/lib/observe", () => ({ observeWarning: vi.fn(), captureError: mocks.capture }));
vi.mock("@/lib/with-org", () => ({ withOrg: async (_orgId: string, callback: (tx: object) => unknown) => callback({
  ptiChecklistTemplate: { findFirst: async () => ({ equipmentType: "CarHaulTruck", sections: [{ key: "engine", label: "Engine", items: [{ key: "oil", label: "Oil", critical: false }] }] }) },
}) }));

import { POST } from "./route";

const entry = { sectionKey: "engine", itemKey: "oil", clientMutationId: "photo-mutation-1234", fileField: "photo_0" };
function form() {
  const data = new FormData();
  const now = new Date().toISOString();
  for (const [key, value] of Object.entries({ clientMutationId: "inspection-mutation-1234", templateId: "template_1", type: "PreTrip", truckId: "truck_1", startedAt: now, completedAt: now, timeZone: "UTC" })) data.set(key, value);
  data.set("items", JSON.stringify([{ sectionKey: "engine", itemKey: "oil", result: "Fail", note: "Leak", severity: "NeedsRepair" }]));
  data.set("signature", new File([PNG], "signature.png", { type: "image/png" }));
  return data;
}
function withPhoto(data = form()) {
  data.set("photos", JSON.stringify([entry]));
  data.set("photo_0", new File([JPEG], "leak.jpg", { type: "image/jpeg" }));
  return data;
}
const request = (body: FormData) => new NextRequest("https://example.com/api/mobile/v1/pti", { method: "POST", body });

describe("PTI submit uploads actual evidence before the atomic write", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.replay.mockResolvedValue({ kind: "none" });
    mocks.settings.mockResolvedValue({ requireDefectPhoto: true, invalidKeys: [] });
    mocks.submit.mockResolvedValue({ ok: true, replayed: false, inspection: { id: "inspection_new" } });
    mocks.recover.mockResolvedValue(null);
    let nextKey = 0;
    mocks.mint.mockImplementation(() => `documents/pti/org_evidence/2026/09/new-${++nextKey}`);
  });

  it("rejects each failed item without an attached file before paying for storage", async () => {
    const response = await POST(request(form()));
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ reason: "photo_required", missingItems: [{ sectionKey: "engine", itemKey: "oil" }] });
    expect(mocks.put).not.toHaveBeenCalled();
    expect(mocks.submit).not.toHaveBeenCalled();
  });

  it("accepts real attached bytes and hands only server-minted pointers to submitPti", async () => {
    const response = await POST(request(withPhoto()));
    expect(response.status).toBe(200);
    expect(mocks.put.mock.calls[0][0]).toEqual(Buffer.from(PNG));
    expect(mocks.put.mock.calls[1][0]).toEqual(Buffer.from(JPEG));
    expect(mocks.submit).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ photos: [{ sectionKey: "engine", itemKey: "oil", clientMutationId: entry.clientMutationId, fileKey: "documents/pti/org_evidence/2026/09/new-2" }] }), expect.anything());
    expect(mocks.put.mock.invocationCallOrder[1]).toBeLessThan(mocks.submit.mock.invocationCallOrder[0]);
    expect(mocks.remove).not.toHaveBeenCalled();
  });

  it("allows older photo-less requests only when the org turns the policy OFF", async () => {
    mocks.settings.mockResolvedValue({ requireDefectPhoto: false, invalidKeys: [] });
    expect((await POST(request(form()))).status).toBe(200);
    expect(mocks.put).toHaveBeenCalledOnce();
  });

  it("rejects metadata-only evidence, forged keys, duplicate IDs and invalid MIME bytes", async () => {
    const missing = form(); missing.set("photos", JSON.stringify([entry]));
    const forgedKey = withPhoto(); forgedKey.set("photos", JSON.stringify([{ ...entry, fileKey: "documents/pti/victim/proof.jpg" }]));
    const duplicate = withPhoto(); duplicate.set("photos", JSON.stringify([entry, { ...entry, fileField: "photo_1" }]));
    const forgedMime = withPhoto(); forgedMime.set("photo_0", new File(["<svg/>"], "leak.jpg", { type: "image/jpeg" }));
    const wrongItem = withPhoto(); wrongItem.set("photos", JSON.stringify([{ ...entry, itemKey: "unrelated" }]));
    for (const body of [missing, forgedKey, duplicate, forgedMime, wrongItem]) {
      const response = await POST(request(body));
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ reason: "invalid_photos" });
    }
    expect(mocks.put).not.toHaveBeenCalled();
  });

  it("preserves a historical accepted inspection before policy or evidence validation", async () => {
    mocks.replay.mockResolvedValue({ kind: "replay", inspection: { id: "old_accepted" } });
    const body = form(); body.set("photos", "malformed legacy retry");
    const response = await POST(request(body));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ replayed: true, inspection: { id: "old_accepted" } });
    expect(mocks.settings).not.toHaveBeenCalled();
    expect(mocks.put).not.toHaveBeenCalled();
  });

  it.each([
    { ok: false, reason: "submission_superseded" },
    { ok: false, reason: "photo_required", issues: ["Policy changed"], missingItems: [{ sectionKey: "engine", itemKey: "oil" }] },
    { ok: true, replayed: true, inspection: { id: "concurrent_winner" } },
  ])("compensates only this request's new signature and photo on a refused or concurrent replay", async (result) => {
    mocks.submit.mockResolvedValue(result);
    const response = await POST(request(withPhoto()));
    expect(response.status).toBe(result.ok ? 200 : result.reason === "submission_superseded" ? 409 : 400);
    expect(mocks.remove.mock.calls.map(([key]) => key)).toEqual(["documents/pti/org_evidence/2026/09/new-1", "documents/pti/org_evidence/2026/09/new-2"]);
  });

  it("compensates all owned uploads if the DB transaction throws", async () => {
    mocks.submit.mockRejectedValue(new Error("transaction rolled back"));
    expect((await POST(request(withPhoto()))).status).toBe(500);
    expect(mocks.remove).toHaveBeenCalledTimes(2);
  });

  it("retains the intended key and cleans up an ambiguous failed PUT before any database write", async () => {
    mocks.put.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error("acknowledgement timeout after remote PUT"));
    expect((await POST(request(withPhoto()))).status).toBe(500);
    expect(mocks.remove.mock.calls.map(([key]) => key)).toEqual(["documents/pti/org_evidence/2026/09/new-1", "documents/pti/org_evidence/2026/09/new-2"]);
    expect(mocks.submit).not.toHaveBeenCalled();
    expect(mocks.recover).not.toHaveBeenCalled();
  });

  it("recovers a lost COMMIT acknowledgement without deleting accepted evidence", async () => {
    mocks.submit.mockRejectedValue(new Error("COMMIT acknowledgement lost"));
    mocks.recover.mockResolvedValue({ inspection: { id: "accepted_before_disconnect" }, referencedKeys: new Set(["documents/pti/org_evidence/2026/09/new-1", "documents/pti/org_evidence/2026/09/new-2"]) });
    const response = await POST(request(withPhoto()));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ replayed: true, inspection: { id: "accepted_before_disconnect" } });
    expect(mocks.remove).not.toHaveBeenCalled();
  });

  it("cleans only this request's unused keys if recovery finds a concurrent winner", async () => {
    mocks.submit.mockRejectedValue(new Error("connection lost"));
    mocks.recover.mockResolvedValue({ inspection: { id: "other_winner" }, referencedKeys: new Set(["documents/pti/org_evidence/2026/09/winner-signature", "documents/pti/org_evidence/2026/09/winner-photo"]) });
    expect((await POST(request(withPhoto()))).status).toBe(200);
    expect(mocks.remove.mock.calls.map(([key]) => key)).toEqual(["documents/pti/org_evidence/2026/09/new-1", "documents/pti/org_evidence/2026/09/new-2"]);
  });

  it("defers cleanup observably when the database cannot resolve upload ownership", async () => {
    mocks.submit.mockRejectedValue(new Error("connection lost"));
    mocks.recover.mockRejectedValue(new Error("database still unavailable"));
    expect((await POST(request(withPhoto()))).status).toBe(500);
    expect(mocks.remove).not.toHaveBeenCalled();
    expect(mocks.capture).toHaveBeenCalledWith(expect.any(Error), expect.objectContaining({ scope: "api.mobile.pti.POST.cleanup_deferred", extra: expect.objectContaining({ uploadedKeys: ["documents/pti/org_evidence/2026/09/new-1", "documents/pti/org_evidence/2026/09/new-2"] }) }));
  });
});
