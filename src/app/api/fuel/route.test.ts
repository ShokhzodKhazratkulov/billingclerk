import { beforeEach, describe, expect, it, vi } from "vitest";
const { session, requireRole, withOrg, logAction, listFuel, createFuel } = vi.hoisted(() => {
  const session = { orgId: "org_1", role: "accountant", email: "acct@example.com", userId: "user_1" };
  return { session, requireRole: vi.fn(async () => session), withOrg: vi.fn(async (_o: string, fn: (tx: unknown) => Promise<unknown>) => fn({})), logAction: vi.fn(async () => undefined), listFuel: vi.fn(), createFuel: vi.fn() };
});
vi.mock("@/lib/require-role", () => ({ requireRole }));
vi.mock("@/lib/with-org", () => ({ withOrg }));
vi.mock("@/lib/audit", () => ({ logAction }));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));
vi.mock("@/lib/fuel/read", () => ({ listFuel }));
vi.mock("@/lib/fuel/write", () => ({ createFuel }));
import { NextRequest } from "next/server";
import { GET, POST } from "./route";
const post = (body: unknown) => new NextRequest("http://local/api/fuel", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
beforeEach(() => { vi.clearAllMocks(); requireRole.mockResolvedValue(session); withOrg.mockImplementation(async (_o: string, fn: (tx: unknown) => Promise<unknown>) => fn({})); });

describe("/api/fuel", () => {
  it("GET pins the office read roles and the parsed query", async () => {
    listFuel.mockResolvedValue({ items: [], nextCursor: null });
    expect((await GET(new NextRequest("http://local/api/fuel?truckId=t1&jurisdiction=tx"))).status).toBe(200);
    expect(requireRole).toHaveBeenCalledWith(["admin", "dispatcher", "accountant", "readonly"]);
    expect(listFuel).toHaveBeenCalledWith(expect.anything(), "org_1", expect.objectContaining({ truckId: "t1", jurisdiction: "TX", take: 200 }));
  });
  it("POST: an accountant may write; the audit row carries the money facts; a dollar string is 400", async () => {
    createFuel.mockResolvedValue({ ok: true, row: { id: "f1" } });
    const body = { truckId: "t1", purchasedOn: "2026-09-01", jurisdiction: "TX", gallonsThousandths: 123456, totalCents: 41287 };
    const res = await POST(post(body));
    expect(res.status).toBe(201);
    expect(requireRole).toHaveBeenCalledWith(["admin", "dispatcher", "accountant"]);
    expect(createFuel).toHaveBeenCalledWith(expect.anything(), "org_1", { userId: "user_1", email: "acct@example.com" }, expect.objectContaining({ totalCents: 41287, productType: "Diesel" }));
    expect(logAction).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ action: "fuel.transaction.create", entityId: "f1", changes: { after: expect.objectContaining({ totalCents: 41287, gallonsThousandths: 123456 }) } }), expect.anything());
    expect((await POST(post({ ...body, totalCents: "412.87" }))).status).toBe(400);
    expect((await POST(post({ ...body, source: "import" }))).status).toBe(400);
    createFuel.mockResolvedValue({ ok: false, refusal: { code: "truck-not-found", status: 404 } });
    expect((await POST(post(body))).status).toBe(404);
  });
});
