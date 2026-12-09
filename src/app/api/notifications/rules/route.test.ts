import { beforeEach, describe, expect, it, vi } from "vitest";
const { session, requireRole, withOrg, logAction, readRules, upsertRules, readiness } = vi.hoisted(() => {
  const session = { orgId: "org_1", role: "admin", email: "admin@example.com", userId: "user_1" };
  return { session, requireRole: vi.fn(async (): Promise<unknown> => session), withOrg: vi.fn(async (_o: string, fn: (tx: unknown) => Promise<unknown>) => fn({})), logAction: vi.fn(async () => undefined), readRules: vi.fn(), upsertRules: vi.fn(), readiness: vi.fn() };
});
vi.mock("@/lib/require-role", () => ({ requireRole }));
vi.mock("@/lib/with-org", () => ({ withOrg }));
vi.mock("@/lib/audit", () => ({ logAction }));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));
vi.mock("@/lib/email", () => ({ emailDeliveryReadiness: readiness }));
vi.mock("@/lib/notifications/read", () => ({ readRules }));
vi.mock("@/lib/notifications/write", () => ({ upsertRules }));
import { NextRequest, NextResponse } from "next/server";
import { GET, PATCH } from "./route";
const patch = (body: unknown) => new NextRequest("http://local/api/notifications/rules", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
beforeEach(() => { vi.clearAllMocks(); requireRole.mockResolvedValue(session); withOrg.mockImplementation(async (_o: string, fn: (tx: unknown) => Promise<unknown>) => fn({})); readRules.mockResolvedValue([]); readiness.mockReturnValue({ ready: false, code: "EMAIL_SENDER_NOT_CONFIGURED", message: "Set RESEND_FROM" }); });

describe("/api/notifications/rules", () => {
  it("GET is admin-only and carries the email readiness fact", async () => {
    const res = await GET();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ rules: [], email: { ready: false, code: "EMAIL_SENDER_NOT_CONFIGURED", message: "Set RESEND_FROM" } });
    expect(requireRole).toHaveBeenCalledWith(["admin"]);
    expect(readiness).toHaveBeenCalledWith("org_1");
    requireRole.mockResolvedValueOnce(NextResponse.json({ error: "Forbidden" }, { status: 403 }));
    expect((await GET()).status).toBe(403);
  });
  it("PATCH upserts only the changed rows, audits, and refuses an unknown lead or channel", async () => {
    const rules = [{ kind: "insurance-expiring", channel: "email", leadDays: 7, enabled: false }];
    expect((await PATCH(patch({ rules }))).status).toBe(200);
    expect(upsertRules).toHaveBeenCalledWith(expect.anything(), "org_1", rules);
    expect(logAction).toHaveBeenCalledWith(session, expect.objectContaining({ action: "settings.notificationRules.update", changes: { after: rules } }), expect.anything());
    expect((await PATCH(patch({ rules: [{ ...rules[0], leadDays: 5 }] }))).status).toBe(400);
    expect((await PATCH(patch({ rules: [{ ...rules[0], channel: "sms" }] }))).status).toBe(400);
    expect((await PATCH(patch({ rules: [] }))).status).toBe(400);
  });
});
