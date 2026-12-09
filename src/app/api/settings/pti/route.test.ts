import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const mocks = vi.hoisted(() => ({
  requireRole: vi.fn(), readPtiSettings: vi.fn(), updatePtiSettings: vi.fn(),
  withOrg: vi.fn(), logActionCritical: vi.fn(),
}));
vi.mock("@/lib/require-role", () => ({ requireRole: mocks.requireRole }));
vi.mock("@/lib/with-org", () => ({ withOrg: mocks.withOrg }));
vi.mock("@/lib/audit-critical", () => ({ logActionCritical: mocks.logActionCritical }));
vi.mock("@/lib/pti-settings", () => ({ readPtiSettings: mocks.readPtiSettings, updatePtiSettings: mocks.updatePtiSettings }));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));

import { GET, PATCH } from "./route";

const actor = { orgId: "org-a", userId: "owner-a", role: "owner" };
const before = { requireDefectPhoto: true, invalidKeys: [] };
const after = { requireDefectPhoto: false, invalidKeys: [] };
const tx = { transaction: true };
const request = (value: unknown) => new NextRequest("https://app.example.test/api/settings/pti", {
  method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(value),
});

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireRole.mockResolvedValue(actor);
  mocks.readPtiSettings.mockResolvedValue(before);
  mocks.updatePtiSettings.mockResolvedValue({ before, after });
  mocks.logActionCritical.mockResolvedValue(undefined);
  mocks.withOrg.mockImplementation(async (_orgId: string, action: (value: object) => unknown) => action(tx));
});

describe("PTI settings API", () => {
  it("reads the active organization's policy with the Company admin role guard", async () => {
    const response = await GET();
    await expect(response.json()).resolves.toEqual(before);
    expect(mocks.requireRole).toHaveBeenCalledWith(["admin"]);
    expect(mocks.readPtiSettings).toHaveBeenCalledWith("org-a");
  });

  it("updates and audits in the same tenant transaction", async () => {
    const response = await PATCH(request({ requireDefectPhoto: false }));
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual(after);
    expect(mocks.requireRole).toHaveBeenCalledWith(["admin"]);
    expect(mocks.withOrg).toHaveBeenCalledWith("org-a", expect.any(Function));
    expect(mocks.updatePtiSettings).toHaveBeenCalledWith(tx, "org-a", { requireDefectPhoto: false });
    expect(mocks.logActionCritical).toHaveBeenCalledWith(actor, expect.objectContaining({
      action: "pti.settings.update", entityType: "OrgConfig", entityId: "org-a",
      changes: { before, after }, route: "PATCH /api/settings/pti",
    }), tx);
  });

  it.each([{}, { requireDefectPhoto: "false" }, { requireDefectPhoto: false, orgId: "org-b" }])(
    "rejects invalid/cross-tenant patch %j before writing", async (value) => {
      expect((await PATCH(request(value))).status).toBe(400);
      expect(mocks.withOrg).not.toHaveBeenCalled();
    },
  );

  it("preserves a denied read without resolving the tenant policy", async () => {
    mocks.requireRole.mockResolvedValue(NextResponse.json({ error: "Forbidden" }, { status: 403 }));
    expect((await GET()).status).toBe(403);
    expect(mocks.readPtiSettings).not.toHaveBeenCalled();
  });

  it("preserves a denied write without opening a transaction", async () => {
    mocks.requireRole.mockResolvedValue(NextResponse.json({ error: "Forbidden" }, { status: 403 }));
    expect((await PATCH(request({ requireDefectPhoto: false }))).status).toBe(403);
    expect(mocks.withOrg).not.toHaveBeenCalled();
  });

  it("fails the policy transaction when its critical audit fails", async () => {
    mocks.logActionCritical.mockRejectedValue(new Error("audit failed"));
    expect((await PATCH(request({ requireDefectPhoto: false }))).status).toBe(500);
  });
});
