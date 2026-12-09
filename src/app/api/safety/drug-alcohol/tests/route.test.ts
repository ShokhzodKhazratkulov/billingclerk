import { beforeEach, describe, expect, it, vi } from "vitest";
const { session, requireRole, withOrg, logAction, listTests, createTest, driverStatuses } = vi.hoisted(() => {
  const session = { orgId: "org_1", role: "admin", email: "admin@example.com", userId: "user_1" };
  return { session, requireRole: vi.fn(async () => session), withOrg: vi.fn(async (_o: string, fn: (tx: unknown) => Promise<unknown>) => fn({})), logAction: vi.fn(async () => undefined), listTests: vi.fn(), createTest: vi.fn(), driverStatuses: vi.fn() };
});
vi.mock("@/lib/require-role", () => ({ requireRole }));
vi.mock("@/lib/with-org", () => ({ withOrg }));
vi.mock("@/lib/audit", () => ({ logAction }));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));
vi.mock("@/lib/drug-alcohol/read", () => ({ listTests, driverStatuses }));
vi.mock("@/lib/drug-alcohol/write", () => ({ createTest }));
import { NextRequest, NextResponse } from "next/server";
import { GET, POST } from "./route";
import { GET as statusGET } from "../status/route";
const post = (body: unknown) => new NextRequest("http://local/api/safety/drug-alcohol/tests", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
beforeEach(() => { vi.clearAllMocks(); requireRole.mockResolvedValue(session); withOrg.mockImplementation(async (_o: string, fn: (tx: unknown) => Promise<unknown>) => fn({})); });

describe("/api/safety/drug-alcohol", () => {
  it("GET is admin-only and AUDITS the read (scope + filter, never rows)", async () => {
    listTests.mockResolvedValue({ items: [], nextCursor: null });
    expect((await GET(new NextRequest("http://local/api/safety/drug-alcohol/tests?driverId=d1&result=Positive"))).status).toBe(200);
    expect(requireRole).toHaveBeenCalledWith(["admin"]);
    expect(logAction).toHaveBeenCalledWith(session, expect.objectContaining({ action: "drugAlcohol.tests.read", entityType: "DrugAlcoholRegister", entityId: "org_1", changes: { filter: expect.objectContaining({ driverId: "d1", result: "Positive" }) }, route: "GET /api/safety/drug-alcohol/tests" }), expect.anything());
    requireRole.mockResolvedValueOnce(NextResponse.json({ error: "Forbidden" }, { status: 403 }) as never);
    expect((await GET(new NextRequest("http://local/api/safety/drug-alcohol/tests"))).status).toBe(403);
  });
  it("status GET audits too", async () => {
    driverStatuses.mockResolvedValue({ drivers: [], counts: {} });
    expect((await statusGET(new NextRequest("http://local/api/safety/drug-alcohol/status"))).status).toBe(200);
    expect(logAction).toHaveBeenCalledWith(session, expect.objectContaining({ action: "drugAlcohol.status.read" }), expect.anything());
  });
  it("POST: defaults Pending, audits the create, 400s a result without a date and an unknown key, maps refusals", async () => {
    createTest.mockResolvedValue({ ok: true, test: { id: "t1" } });
    const body = { driverId: "d1", testType: "PreEmployment", orderedOn: "2026-09-01" };
    expect((await POST(post(body))).status).toBe(201);
    expect(createTest).toHaveBeenCalledWith(expect.anything(), "org_1", { email: "admin@example.com" }, expect.objectContaining({ result: "Pending", substance: "Both" }));
    expect(logAction).toHaveBeenCalledWith(session, expect.objectContaining({ action: "drugAlcohol.test.create", entityId: "t1" }), expect.anything());
    expect((await POST(post({ ...body, result: "Negative" }))).status).toBe(400);
    expect((await POST(post({ ...body, voidedAt: null }))).status).toBe(400);
    createTest.mockResolvedValue({ ok: false, refusal: { code: "driver-not-found", status: 404 } });
    expect((await POST(post(body))).status).toBe(404);
  });
});
