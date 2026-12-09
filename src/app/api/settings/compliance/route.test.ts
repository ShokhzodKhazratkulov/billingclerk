import { beforeEach, describe, expect, it } from "vitest";
import { vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const mocks = vi.hoisted(() => ({
  requireOrgSession: vi.fn(),
  requireRole: vi.fn(),
  readComplianceSettings: vi.fn(),
  updateComplianceSettingsTx: vi.fn(),
  withOrg: vi.fn(),
  logActionCritical: vi.fn(),
}));

vi.mock("@/lib/require-auth", () => ({ requireOrgSession: mocks.requireOrgSession }));
vi.mock("@/lib/require-role", () => ({ requireRole: mocks.requireRole }));
vi.mock("@/lib/with-org", () => ({ withOrg: mocks.withOrg }));
vi.mock("@/lib/audit-critical", () => ({ logActionCritical: mocks.logActionCritical }));
vi.mock("@/lib/compliance/settings", () => ({
  readComplianceSettings: mocks.readComplianceSettings,
  updateComplianceSettingsTx: mocks.updateComplianceSettingsTx,
}));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));

import { GET, PATCH } from "./route";

const actor = { orgId: "org-a", userId: "user-1", role: "admin" };
const settings = { leadDaysByKey: { "Driver:CDL": 60 }, invalidKeys: [] };

function patchRequest(body: unknown) {
  return new NextRequest("https://app.example.test/api/settings/compliance", {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireOrgSession.mockResolvedValue(actor);
  mocks.requireRole.mockResolvedValue(actor);
  mocks.readComplianceSettings.mockResolvedValue(settings);
  mocks.withOrg.mockImplementation(async (_orgId: string, fn: (tx: object) => unknown) => fn({ tx: true }));
  mocks.updateComplianceSettingsTx.mockResolvedValue({
    before: { leadDaysByKey: { "Driver:CDL": 45 }, invalidKeys: [] },
    after: settings,
  });
});

describe("compliance settings route (FND-2 in-app half, §8.11)", () => {
  it("GET returns the resolved settings for the caller's org, for any org session", async () => {
    const response = await GET();
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual(settings);
    expect(mocks.readComplianceSettings).toHaveBeenCalledWith("org-a");
    expect(mocks.requireOrgSession).toHaveBeenCalled();
  });

  it("PATCH updates and audits in the same tenant transaction, gated admin-only", async () => {
    const response = await PATCH(patchRequest({ "Driver:CDL": 45 }));
    expect(response.status).toBe(200);
    expect(mocks.requireRole).toHaveBeenCalledWith(["admin"]);
    expect(mocks.updateComplianceSettingsTx).toHaveBeenCalledWith({ tx: true }, "org-a", { "Driver:CDL": 45 });
    expect(mocks.logActionCritical).toHaveBeenCalledWith(
      actor,
      expect.objectContaining({ action: "compliance.settings.update", entityId: "org-a" }),
      { tx: true }
    );
  });

  it("a non-admin PATCH is refused before touching the database — the requireRole gate's own response wins, and nothing is written", async () => {
    mocks.requireRole.mockResolvedValue(NextResponse.json({ error: "Forbidden" }, { status: 403 }));
    const response = await PATCH(patchRequest({ "Driver:CDL": 45 }));
    expect(response.status).toBe(403);
    expect(mocks.withOrg).not.toHaveBeenCalled();
  });

  it.each(["dispatcher", "accountant", "readonly"] as const)(
    "%s cannot PATCH — requireRole(['admin']) is the only gate consulted",
    async () => {
      // requireRole itself decides the refusal; this asserts the ROUTE calls
      // it with exactly ["admin"] rather than special-casing any role here.
      mocks.requireRole.mockResolvedValue(NextResponse.json({ error: "Forbidden" }, { status: 403 }));
      const response = await PATCH(patchRequest({ "Driver:CDL": 45 }));
      expect(response.status).toBe(403);
      expect(mocks.requireRole).toHaveBeenCalledWith(["admin"]);
      expect(mocks.withOrg).not.toHaveBeenCalled();
    }
  );

  it("an unauthenticated PATCH is refused and nothing is written", async () => {
    mocks.requireRole.mockResolvedValue(NextResponse.json({ error: "Unauthorized" }, { status: 401 }));
    const response = await PATCH(patchRequest({ "Driver:CDL": 45 }));
    expect(response.status).toBe(401);
    expect(mocks.withOrg).not.toHaveBeenCalled();
  });

  it("an unknown catalog key 400s before touching the database (C-24: no stored orphan)", async () => {
    const response = await PATCH(patchRequest({ "Org:Hazmat": 30 }));
    expect(response.status).toBe(400);
    expect(mocks.withOrg).not.toHaveBeenCalled();
  });

  it.each([
    [{ "Driver:CDL": 400 }, 400],
    [{ "Driver:CDL": -1 }, 400],
    [{ "Driver:CDL": 0 }, 200],
  ] as const)("range boundary %o -> %i (0 is a legal 'never announce', not a rejected falsy)", async (body, status) => {
    const response = await PATCH(patchRequest(body));
    expect(response.status).toBe(status);
    if (status === 400) expect(mocks.withOrg).not.toHaveBeenCalled();
  });

  it("an empty patch object 400s (mirrors tripSettingsPatchSchema's non-empty rule)", async () => {
    const response = await PATCH(patchRequest({}));
    expect(response.status).toBe(400);
    expect(mocks.withOrg).not.toHaveBeenCalled();
  });
});
