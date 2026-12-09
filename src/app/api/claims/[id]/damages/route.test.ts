import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  session,
  requireRole,
  withOrg,
  linkDamages,
  unlinkDamage,
  updateLinkDetails,
  createStorageCleanupIntentInTx,
  captureError,
  tx,
} = vi.hoisted(() => {
  const session = { orgId: "org_1", role: "dispatcher", email: "d@example.com", userId: "user_1" };
  const tx = {};
  return {
    session,
    tx,
    requireRole: vi.fn(async () => session),
    withOrg: vi.fn(async (_orgId: string, fn: (transaction: unknown) => Promise<unknown>) => fn(tx)),
    linkDamages: vi.fn(),
    unlinkDamage: vi.fn(),
    updateLinkDetails: vi.fn(),
    createStorageCleanupIntentInTx: vi.fn(),
    captureError: vi.fn(),
  };
});

vi.mock("@/lib/require-role", () => ({ requireRole }));
vi.mock("@/lib/with-org", () => ({ withOrg }));
vi.mock("@/lib/observe", () => ({ captureError }));
vi.mock("@/lib/claims/claim-evidence", () => ({ linkDamages, unlinkDamage, updateLinkDetails }));
vi.mock("@/lib/storage-write-intent", () => ({ createStorageCleanupIntentInTx }));

import { NextRequest, NextResponse } from "next/server";
import { DELETE, PATCH, POST } from "./route";

const params = { params: Promise.resolve({ id: "claim_1" }) };
const forbidden = () => NextResponse.json({ error: "Forbidden" }, { status: 403 }) as never;
const json = (method: string, body: unknown) =>
  new NextRequest("http://local/api/claims/claim_1/damages", { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

beforeEach(() => {
  vi.clearAllMocks();
  requireRole.mockResolvedValue(session);
  withOrg.mockImplementation(async (_orgId: string, fn: (transaction: unknown) => Promise<unknown>) => fn(tx));
});

describe("POST /api/claims/[id]/damages", () => {
  it("links with the write-role gate; the body carries ids ONLY (the snapshot is server-side, C-30)", async () => {
    linkDamages.mockResolvedValue({ ok: true, links: [{ id: "l1" }], version: 3 });
    const res = await POST(json("POST", { expectedVersion: 2, damageIds: ["d1", "d2"] }), params);
    expect(res.status).toBe(201);
    expect(requireRole).toHaveBeenCalledWith(["admin", "dispatcher"]);
    expect(linkDamages).toHaveBeenCalledWith(expect.anything(), "org_1", "claim_1", 2, ["d1", "d2"], expect.objectContaining({ route: "POST /api/claims/[id]/damages" }));
    expect(await res.json()).toEqual({ links: [{ id: "l1" }], claim: { version: 3 } });
  });

  it("400s a body that smuggles a snapshot field or duplicate ids; writer not called", async () => {
    expect((await POST(json("POST", { expectedVersion: 0, damageIds: ["d1"], phase: "Pickup" }), params)).status).toBe(400);
    expect((await POST(json("POST", { expectedVersion: 0, damageIds: ["d1", "d1"] }), params)).status).toBe(400);
    expect((await POST(json("POST", { expectedVersion: 0, damageIds: [] }), params)).status).toBe(400);
    expect(linkDamages).not.toHaveBeenCalled();
  });

  it("maps every evidence refusal to its status", async () => {
    for (const [code, status, detail] of [
      ["damage-not-on-inspection", 404, { missing: ["d9"] }],
      ["phase-unsigned", 409, { damageId: "d1", phase: "Delivery" }],
      ["already-linked", 409, { damageIds: ["d1"] }],
      ["stale-version", 409, { currentVersion: 5 }],
      ["not-editable", 409, { status: "Approved" }],
      ["inspection-not-found", 422, { reason: "claim-cites-no-inspection" }],
    ] as const) {
      linkDamages.mockResolvedValue({ ok: false, refusal: { code, status, detail } });
      const res = await POST(json("POST", { expectedVersion: 0, damageIds: ["d1"] }), params);
      expect(res.status, code).toBe(status);
      expect(await res.json()).toMatchObject({ error: code, ...detail });
    }
  });

  it("readonly / driver → 403, writer not called", async () => {
    requireRole.mockResolvedValue(forbidden());
    expect((await POST(json("POST", { expectedVersion: 0, damageIds: ["d1"] }), params)).status).toBe(403);
    expect(linkDamages).not.toHaveBeenCalled();
  });

  it("a FK violation → 409, never 500", async () => {
    linkDamages.mockRejectedValue({ code: "P2003" });
    expect((await POST(json("POST", { expectedVersion: 0, damageIds: ["d1"] }), params)).status).toBe(409);
  });
});

describe("DELETE /api/claims/[id]/damages", () => {
  it("unlinks from query params and atomically enqueues attached-invoice cleanup", async () => {
    const removedKey = "documents/claims/org_1/2026/08/invoice.pdf";
    unlinkDamage.mockResolvedValue({
      ok: true,
      version: 4,
      removedRepairInvoiceFileKey: removedKey,
    });
    const res = await DELETE(new NextRequest("http://local/api/claims/claim_1/damages?damageId=d1&expectedVersion=3", { method: "DELETE" }), params);
    expect(res.status).toBe(200);
    expect(unlinkDamage).toHaveBeenCalledWith(expect.anything(), "org_1", "claim_1", 3, "d1", expect.anything());
    expect(createStorageCleanupIntentInTx).toHaveBeenCalledWith(tx, {
      orgId: "org_1",
      key: removedKey,
      surface: "claim-repair-invoice",
    });
  });

  it("does not turn a corrupt cross-org removed pointer into delete authority", async () => {
    unlinkDamage.mockResolvedValue({
      ok: true,
      version: 4,
      removedRepairInvoiceFileKey:
        "documents/claims/org_2/2026/08/private.pdf",
    });

    const res = await DELETE(new NextRequest("http://local/api/claims/claim_1/damages?damageId=d1&expectedVersion=3", { method: "DELETE" }), params);

    expect(res.status).toBe(200);
    expect(createStorageCleanupIntentInTx).not.toHaveBeenCalled();
    expect(captureError).toHaveBeenCalledWith(
      expect.any(Error),
      expect.objectContaining({ scope: "api.claims.damages.unlink.namespace" })
    );
  });

  it("maps link-not-found and malformed query input", async () => {
    unlinkDamage.mockResolvedValue({ ok: false, refusal: { code: "link-not-found", status: 404 } });
    expect((await DELETE(new NextRequest("http://local/api/claims/claim_1/damages?damageId=d1&expectedVersion=3", { method: "DELETE" }), params)).status).toBe(404);
    expect((await DELETE(new NextRequest("http://local/api/claims/claim_1/damages?damageId=d1", { method: "DELETE" }), params)).status).toBe(400);
  });
});

describe("PATCH /api/claims/[id]/damages", () => {
  it("estimate/vendor on one link with money converted once; the file key is never body-writable", async () => {
    updateLinkDetails.mockResolvedValue({ ok: true, link: { id: "l1" }, version: 5 });
    const res = await PATCH(json("PATCH", { expectedVersion: 4, damageId: "d1", estimateCents: "$1,250.50", repairVendor: "Joe's Body" }), params);
    expect(res.status).toBe(200);
    expect(updateLinkDetails).toHaveBeenCalledWith(expect.anything(), "org_1", "claim_1", 4, "d1", { estimateCents: 125050, repairVendor: "Joe's Body" }, expect.anything());
    expect((await PATCH(json("PATCH", { expectedVersion: 4, damageId: "d1", repairInvoiceFileKey: "documents/claims/org_2/x.pdf" }), params)).status).toBe(400);
  });
});
