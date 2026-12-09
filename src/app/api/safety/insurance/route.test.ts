import { beforeEach, describe, expect, it, vi } from "vitest";
const { session, requireRole, withOrg, logAction, listPolicies, createPolicy } = vi.hoisted(() => {
  const session = { orgId: "org_1", role: "accountant", email: "acct@example.com", userId: "user_1" };
  return { session, requireRole: vi.fn(async (): Promise<unknown> => session), withOrg: vi.fn(async (_o: string, fn: (tx: unknown) => Promise<unknown>) => fn({})), logAction: vi.fn(async () => undefined), listPolicies: vi.fn(), createPolicy: vi.fn() };
});
vi.mock("@/lib/require-role", () => ({ requireRole }));
vi.mock("@/lib/with-org", () => ({ withOrg }));
vi.mock("@/lib/audit", () => ({ logAction }));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));
vi.mock("@/lib/insurance/read", () => ({ listPolicies }));
vi.mock("@/lib/insurance/write", () => ({ createPolicy }));
import { NextRequest } from "next/server";
import { GET, POST } from "./route";
const post = (body: unknown) => new NextRequest("http://local/api/safety/insurance", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
beforeEach(() => { vi.clearAllMocks(); requireRole.mockResolvedValue(session); withOrg.mockImplementation(async (_o: string, fn: (tx: unknown) => Promise<unknown>) => fn({})); });

describe("/api/safety/insurance", () => {
  it("GET pins the office read roles and the parsed query", async () => {
    listPolicies.mockResolvedValue({ items: [], counts: {}, leadDays: 30 });
    expect((await GET(new NextRequest("http://local/api/safety/insurance?coverageKind=Cargo&includeEnded=1"))).status).toBe(200);
    expect(requireRole).toHaveBeenCalledWith(["admin", "dispatcher", "accountant", "readonly"]);
    expect(listPolicies).toHaveBeenCalledWith(expect.anything(), "org_1", { coverageKind: "Cargo", includeEnded: true });
    expect((await GET(new NextRequest("http://local/api/safety/insurance?coverageKind=Pet"))).status).toBe(400);
  });
  it("POST: admin/accountant write; the audit row carries the money facts; a dollar string and a bad term are 400", async () => {
    createPolicy.mockResolvedValue({ ok: true, policy: { id: "p1" } });
    const body = { coverageKind: "AutoLiability", insurerName: "Progressive", policyNumber: "CA-1", limitCents: 100000000, premiumCents: 1800000, effectiveOn: "2026-01-01", expiresOn: "2027-01-01" };
    expect((await POST(post(body))).status).toBe(201);
    expect(requireRole).toHaveBeenCalledWith(["admin", "accountant"]);
    expect(createPolicy).toHaveBeenCalledWith(expect.anything(), "org_1", { email: "acct@example.com" }, expect.objectContaining({ limitCents: 100000000, certificateHolders: [] }));
    expect(logAction).toHaveBeenCalledWith(session, expect.objectContaining({ action: "insurance.policy.create", entityId: "p1", changes: { after: expect.objectContaining({ limitCents: 100000000, premiumCents: 1800000 }) } }), expect.anything());
    expect((await POST(post({ ...body, limitCents: "1000000.00" }))).status).toBe(400);
    expect((await POST(post({ ...body, expiresOn: "2025-12-31" }))).status).toBe(400);
    expect((await POST(post({ ...body, cancelledOn: "2026-02-01" }))).status).toBe(400);
  });
});
