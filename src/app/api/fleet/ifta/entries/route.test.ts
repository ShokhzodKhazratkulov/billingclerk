import { beforeEach, describe, expect, it, vi } from "vitest";
const { session, requireRole, withOrg, logAction, listIftaEntries, upsertIftaEntry, deleteIftaEntry } = vi.hoisted(() => {
  const session = { orgId: "org_1", role: "dispatcher", email: "disp@example.com", userId: "user_1" };
  return {
    session, requireRole: vi.fn(async () => session), withOrg: vi.fn(async (_o: string, fn: (tx: unknown) => Promise<unknown>) => fn({})), logAction: vi.fn(async () => undefined),
    listIftaEntries: vi.fn(), upsertIftaEntry: vi.fn(), deleteIftaEntry: vi.fn(),
  };
});
vi.mock("@/lib/require-role", () => ({ requireRole }));
vi.mock("@/lib/with-org", () => ({ withOrg }));
vi.mock("@/lib/audit", () => ({ logAction }));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));
vi.mock("@/lib/ifta/read", () => ({ listIftaEntries }));
vi.mock("@/lib/ifta/write", () => ({ upsertIftaEntry, deleteIftaEntry }));
import { NextRequest } from "next/server";
import { DELETE, GET, PUT } from "./route";
const req = (method: string, body: unknown) => new NextRequest("http://local/api/fleet/ifta/entries", { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
beforeEach(() => { vi.clearAllMocks(); requireRole.mockResolvedValue(session); withOrg.mockImplementation(async (_o: string, fn: (tx: unknown) => Promise<unknown>) => fn({})); });

describe("/api/fleet/ifta/entries", () => {
  it("GET pins the office read roles and requires a well-formed quarter", async () => {
    listIftaEntries.mockResolvedValue([]);
    expect((await GET(new NextRequest("http://local/api/fleet/ifta/entries?quarter=2026-Q3"))).status).toBe(200);
    expect(requireRole).toHaveBeenCalledWith(["admin", "dispatcher", "accountant", "readonly"]);
    expect(listIftaEntries).toHaveBeenCalledWith(expect.anything(), "org_1", "2026-Q3");
    expect((await GET(new NextRequest("http://local/api/fleet/ifta/entries?quarter=2026-Q7"))).status).toBe(400);
    expect((await GET(new NextRequest("http://local/api/fleet/ifta/entries"))).status).toBe(400);
  });
  it("PUT: a dispatcher may enter miles; the audit row carries before/after; garbage is 400; a missing truck 404", async () => {
    upsertIftaEntry.mockResolvedValue({ ok: true, entry: { id: "e1", truckId: "t1", quarter: "2026-Q3", jurisdiction: "TX", totalMiles: 500 }, before: 400 });
    const body = { truckId: "t1", quarter: "2026-Q3", jurisdiction: "tx", totalMiles: 500 };
    const res = await PUT(req("PUT", body));
    expect(res.status).toBe(200);
    expect(requireRole).toHaveBeenCalledWith(["admin", "dispatcher", "accountant"]);
    expect(upsertIftaEntry).toHaveBeenCalledWith(expect.anything(), "org_1", { email: "disp@example.com" }, expect.objectContaining({ jurisdiction: "TX", totalMiles: 500, source: null }));
    expect(logAction).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ action: "ifta.miles.upsert", entityId: "e1", changes: { before: { totalMiles: 400 }, after: expect.objectContaining({ totalMiles: 500 }) } }), expect.anything());
    expect((await PUT(req("PUT", { ...body, totalMiles: 12.5 }))).status).toBe(400);
    expect((await PUT(req("PUT", { ...body, totalMiles: "500" }))).status).toBe(400);
    expect((await PUT(req("PUT", { ...body, createdByEmail: "x" }))).status).toBe(400);
    upsertIftaEntry.mockResolvedValue({ ok: false, refusal: { code: "truck-not-found", status: 404 } });
    expect((await PUT(req("PUT", body))).status).toBe(404);
    expect(logAction).toHaveBeenCalledTimes(1);
  });
  it("DELETE audits the removed miles and 404s an unknown id", async () => {
    deleteIftaEntry.mockResolvedValue({ ok: true, entry: { id: "e1", truckId: "t1", quarter: "2026-Q3", jurisdiction: "TX", totalMiles: 500 }, before: 500 });
    expect((await DELETE(req("DELETE", { id: "e1" }))).status).toBe(200);
    expect(logAction).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ action: "ifta.miles.delete", entityId: "e1", changes: { before: { truckId: "t1", quarter: "2026-Q3", jurisdiction: "TX", totalMiles: 500 } } }), expect.anything());
    deleteIftaEntry.mockResolvedValue({ ok: false, refusal: { code: "not-found", status: 404 } });
    expect((await DELETE(req("DELETE", { id: "nope" }))).status).toBe(404);
    expect((await DELETE(req("DELETE", {}))).status).toBe(400);
  });
});
