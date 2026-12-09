import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const mocks = vi.hoisted(() => ({
  requireOrgSession: vi.fn(),
  requireRole: vi.fn(),
  readTripSettings: vi.fn(),
  updateTripSettingsTx: vi.fn(),
  withOrg: vi.fn(),
  logActionCritical: vi.fn(),
}));

vi.mock("@/lib/require-auth", () => ({ requireOrgSession: mocks.requireOrgSession }));
vi.mock("@/lib/require-role", () => ({ requireRole: mocks.requireRole }));
vi.mock("@/lib/with-org", () => ({ withOrg: mocks.withOrg }));
vi.mock("@/lib/audit-critical", () => ({ logActionCritical: mocks.logActionCritical }));
vi.mock("@/lib/trips/settings", () => ({
  readTripSettings: mocks.readTripSettings,
  updateTripSettingsTx: mocks.updateTripSettingsTx,
}));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));

import { GET, PATCH } from "./route";

const actor = { orgId: "org-a", userId: "user-1", role: "owner" };
const settings = {
  tripsEnabled: true,
  fleetAssetsEnabled: true,
  defaultOperationsView: "trips",
  capacityOverrideRoles: ["owner"],
  requirePtiForRelease: false,
  driverPayEnabled: false,
  invalidKeys: [],
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireOrgSession.mockResolvedValue(actor);
  mocks.requireRole.mockResolvedValue(actor);
  mocks.readTripSettings.mockResolvedValue(settings);
  mocks.withOrg.mockImplementation(async (_orgId: string, fn: (tx: object) => unknown) => fn({ tx: true }));
  mocks.updateTripSettingsTx.mockResolvedValue({ before: { ...settings, tripsEnabled: false }, after: settings });
});

describe("Trip settings route", () => {
  it("returns the strict effective settings for the active organization", async () => {
    const response = await GET();
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual(settings);
    expect(mocks.readTripSettings).toHaveBeenCalledWith("org-a");
  });

  it("updates and audits in the same tenant transaction", async () => {
    const request = new NextRequest("https://app.example.test/api/settings/trips", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ tripsEnabled: true }),
    });
    const response = await PATCH(request);
    expect(response.status).toBe(200);
    expect(mocks.requireRole).toHaveBeenCalledWith(["admin"]);
    expect(mocks.updateTripSettingsTx).toHaveBeenCalledWith({ tx: true }, "org-a", { tripsEnabled: true });
    expect(mocks.logActionCritical).toHaveBeenCalledWith(
      actor,
      expect.objectContaining({ action: "trip.settings.update", entityId: "org-a" }),
      { tx: true }
    );
  });

  it("rejects unknown settings before touching the database", async () => {
    const response = await PATCH(new NextRequest("https://app.example.test/api/settings/trips", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ surprise: true }),
    }));
    expect(response.status).toBe(400);
    expect(mocks.withOrg).not.toHaveBeenCalled();
  });

  it("allows an admin to enable the installed Trip pay controls", async () => {
    const response = await PATCH(new NextRequest("https://app.example.test/api/settings/trips", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ driverPayEnabled: true }),
    }));
    expect(response.status).toBe(200);
    expect(mocks.updateTripSettingsTx).toHaveBeenCalledWith(
      { tx: true },
      "org-a",
      { driverPayEnabled: true }
    );
  });

  it("preserves the authorization response", async () => {
    mocks.requireRole.mockResolvedValue(NextResponse.json({ error: "Forbidden" }, { status: 403 }));
    const response = await PATCH(new NextRequest("https://app.example.test/api/settings/trips", {
      method: "PATCH",
      body: JSON.stringify({ tripsEnabled: true }),
    }));
    expect(response.status).toBe(403);
    expect(mocks.withOrg).not.toHaveBeenCalled();
  });
});
