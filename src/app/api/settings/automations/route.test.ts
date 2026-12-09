import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const mocks = vi.hoisted(() => ({
  session: { orgId: "org-a", userId: "u1", email: "admin@example.com", role: "admin" },
  requireOrgSession: vi.fn(),
  requireRole: vi.fn(),
  getAutomationPrefs: vi.fn(),
  setAutomation: vi.fn(),
  withOrg: vi.fn(),
  logAction: vi.fn(),
  captureError: vi.fn(),
  byOrg: new Map<string, { reconAgent: boolean; verifyAgent: boolean }>(),
}));

const defaultPrefs = () => ({ reconAgent: true, verifyAgent: true });
const tx = { marker: "same-org-transaction" };

vi.mock("@/lib/require-auth", () => ({ requireOrgSession: () => mocks.requireOrgSession() }));
vi.mock("@/lib/require-role", () => ({ requireRole: (roles: string[]) => mocks.requireRole(roles) }));
vi.mock("@/lib/automation-prefs", () => ({
  getAutomationPrefs: (...args: unknown[]) => mocks.getAutomationPrefs(...args),
  setAutomation: (...args: unknown[]) => mocks.setAutomation(...args),
}));
vi.mock("@/lib/with-org", () => ({ withOrg: (...args: unknown[]) => mocks.withOrg(...args) }));
vi.mock("@/lib/audit", () => ({ logAction: (...args: unknown[]) => mocks.logAction(...args) }));
vi.mock("@/lib/observe", () => ({ captureError: (...args: unknown[]) => mocks.captureError(...args) }));

import { GET, PATCH } from "./route";

function patch(body: unknown) {
  return new NextRequest("http://x/api/settings/automations", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.byOrg.clear();
  mocks.requireOrgSession.mockResolvedValue(mocks.session);
  mocks.requireRole.mockResolvedValue(mocks.session);
  mocks.getAutomationPrefs.mockImplementation((orgId: string) => mocks.byOrg.get(orgId) ?? defaultPrefs());
  mocks.withOrg.mockImplementation((_orgId: string, fn: (client: typeof tx) => unknown) => fn(tx));
  mocks.setAutomation.mockImplementation((orgId: string, key: keyof ReturnType<typeof defaultPrefs>, enabled: boolean) => {
    mocks.byOrg.set(orgId, { ...(mocks.byOrg.get(orgId) ?? defaultPrefs()), [key]: enabled });
  });
  mocks.logAction.mockResolvedValue(undefined);
});

describe("GET /api/settings/automations", () => {
  it("returns absent-row ON defaults to any authenticated org member", async () => {
    mocks.requireOrgSession.mockResolvedValue({ ...mocks.session, role: "readonly" });
    const response = await GET();
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual(defaultPrefs());
    expect(mocks.getAutomationPrefs).toHaveBeenCalledWith("org-a");
    expect(mocks.requireRole).not.toHaveBeenCalled();
  });

  it("fails closed when session resolution fails", async () => {
    mocks.requireOrgSession.mockResolvedValue(NextResponse.json({ error: "Unauthorized" }, { status: 401 }));
    expect((await GET()).status).toBe(401);
    expect(mocks.getAutomationPrefs).not.toHaveBeenCalled();
  });

  it("captures an unexpected preference read failure", async () => {
    mocks.getAutomationPrefs.mockRejectedValue(new Error("read failed"));
    const response = await GET();
    expect(response.status).toBe(500);
    expect(mocks.captureError).toHaveBeenCalledWith(expect.any(Error), expect.objectContaining({
      scope: "api.settings.automations.GET",
    }));
  });
});

describe("PATCH /api/settings/automations", () => {
  it.each(["owner", "admin"])("allows %s and returns the authoritative full state", async (role) => {
    mocks.requireRole.mockResolvedValue({ ...mocks.session, role });
    const response = await PATCH(patch({ key: "verifyAgent", enabled: false }));
    expect(response.status).toBe(200);
    expect(mocks.requireRole).toHaveBeenCalledWith(["owner", "admin"]);
    expect(mocks.setAutomation).toHaveBeenCalledWith("org-a", "verifyAgent", false, tx);
    expect(mocks.getAutomationPrefs).toHaveBeenCalledWith("org-a", tx);
    await expect(response.json()).resolves.toEqual({ ...defaultPrefs(), verifyAgent: false });
  });

  it.each(["dispatcher", "accountant", "driver", "readonly"])("denies %s before writing", async (role) => {
    mocks.requireRole.mockResolvedValue(NextResponse.json({ error: `Forbidden: ${role}` }, { status: 403 }));
    const response = await PATCH(patch({ key: "reconAgent", enabled: false }));
    expect(response.status).toBe(403);
    expect(mocks.setAutomation).not.toHaveBeenCalled();
    expect(mocks.logAction).not.toHaveBeenCalled();
  });

  it.each([
    ["invalid key", { key: "billing", enabled: false }],
    ["missing enabled", { key: "reconAgent" }],
    ["wrong enabled type", { key: "reconAgent", enabled: "no" }],
    ["extra field", { key: "reconAgent", enabled: false, rawKey: "automation_other:org-b" }],
  ])("rejects %s before opening a write transaction", async (_name, body) => {
    const response = await PATCH(patch(body));
    expect(response.status).toBe(400);
    expect(mocks.withOrg).not.toHaveBeenCalled();
    expect(mocks.setAutomation).not.toHaveBeenCalled();
  });

  it("rejects malformed JSON before opening a write transaction", async () => {
    const request = new NextRequest("http://x/api/settings/automations", {
      method: "PATCH",
      body: "{not-json",
    });
    expect((await PATCH(request)).status).toBe(400);
    expect(mocks.withOrg).not.toHaveBeenCalled();
  });

  it("uses the authenticated org for storage and the authoritative reread", async () => {
    mocks.byOrg.set("org-b", { ...defaultPrefs(), reconAgent: true });
    await PATCH(patch({ key: "reconAgent", enabled: false }));
    expect(mocks.byOrg.get("org-b")?.reconAgent).toBe(true);
    expect(mocks.byOrg.get("org-a")?.reconAgent).toBe(false);
    expect(mocks.getAutomationPrefs).toHaveBeenLastCalledWith("org-a", tx);
  });

  it("awaits the audit in the same transaction before returning", async () => {
    let releaseAudit: (() => void) | undefined;
    mocks.logAction.mockImplementation(() => new Promise<void>((resolve) => { releaseAudit = resolve; }));
    let settled = false;
    const pending = PATCH(patch({ key: "verifyAgent", enabled: false })).then((response) => {
      settled = true;
      return response;
    });
    await vi.waitFor(() => expect(mocks.logAction).toHaveBeenCalled());
    expect(settled).toBe(false);
    expect(mocks.logAction).toHaveBeenCalledWith(mocks.session, expect.objectContaining({
      action: "settings.automation.update",
      changes: { key: "verifyAgent", enabled: false },
    }), tx);
    releaseAudit?.();
    expect((await pending).status).toBe(200);
  });

  it("returns 500 without audit or reread when the preference write fails", async () => {
    mocks.setAutomation.mockRejectedValue(new Error("write failed"));
    const response = await PATCH(patch({ key: "reconAgent", enabled: false }));
    expect(response.status).toBe(500);
    expect(mocks.logAction).not.toHaveBeenCalled();
    expect(mocks.getAutomationPrefs).not.toHaveBeenCalled();
    expect(mocks.captureError).toHaveBeenCalledWith(expect.any(Error), expect.objectContaining({
      scope: "api.settings.automations.PATCH",
    }));
  });

  it("returns 500 from inside the transaction when the authoritative reread fails", async () => {
    mocks.getAutomationPrefs.mockRejectedValue(new Error("reread failed"));
    const response = await PATCH(patch({ key: "verifyAgent", enabled: false }));
    expect(response.status).toBe(500);
    expect(mocks.logAction).toHaveBeenCalled();
    expect(mocks.getAutomationPrefs).toHaveBeenCalledWith("org-a", tx);
    expect(mocks.captureError).toHaveBeenCalled();
  });
});
