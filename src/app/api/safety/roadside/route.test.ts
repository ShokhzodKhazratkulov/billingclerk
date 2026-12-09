import { beforeEach, describe, expect, it, vi } from "vitest";

const { session, requireRole, withOrg, logAction, captureError, createInspection, listInspections } = vi.hoisted(() => {
  const session = { orgId: "org_1", role: "admin", email: "admin@example.com", userId: "user_1" };
  return {
    session,
    requireRole: vi.fn(async () => session),
    withOrg: vi.fn(async (_orgId: string, fn: (tx: unknown) => Promise<unknown>) => fn({})),
    logAction: vi.fn(async () => undefined),
    captureError: vi.fn(),
    createInspection: vi.fn(),
    listInspections: vi.fn(),
  };
});
vi.mock("@/lib/require-role", () => ({ requireRole }));
vi.mock("@/lib/with-org", () => ({ withOrg }));
vi.mock("@/lib/audit", () => ({ logAction }));
vi.mock("@/lib/observe", () => ({ captureError }));
vi.mock("@/lib/roadside/write", () => ({ createInspection }));
vi.mock("@/lib/roadside/read", () => ({ listInspections }));

import { NextRequest, NextResponse } from "next/server";
import { MoneyError } from "@/lib/money";
import { GET, POST } from "./route";

const VALID = { reportNumber: "TX-2026-000123", inspectionDate: "2026-08-30", level: 1, driverId: "drv_1" };
const getRequest = (query = "") => new NextRequest(`http://local/api/safety/roadside${query}`);
const postRequest = (body: unknown) =>
  new NextRequest("http://local/api/safety/roadside", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
const forbidden = () => NextResponse.json({ error: "Forbidden" }, { status: 403 }) as never;

beforeEach(() => {
  vi.clearAllMocks();
  requireRole.mockResolvedValue(session);
  withOrg.mockImplementation(async (_orgId: string, fn: (tx: unknown) => Promise<unknown>) => fn({}));
});

describe("GET /api/safety/roadside", () => {
  it("pins the exact four read roles — driver must never appear — and delegates the parsed query", async () => {
    listInspections.mockResolvedValue({ items: [], nextCursor: null });
    const res = await GET(getRequest("?status=Open&includeArchived=1&take=20"));
    expect(res.status).toBe(200);
    expect(requireRole).toHaveBeenCalledWith(["admin", "dispatcher", "accountant", "readonly"]);
    expect(listInspections).toHaveBeenCalledWith(expect.anything(), "org_1", expect.objectContaining({ status: "Open", includeArchived: true, take: 20 }));
  });

  it("400s a bad query (take=101, a stray ?outOfService filter) before touching tenant data", async () => {
    expect((await GET(getRequest("?take=101"))).status).toBe(400);
    expect((await GET(getRequest("?outOfService=1"))).status).toBe(400);
    expect(listInspections).not.toHaveBeenCalled();
  });

  it("a driver-role session is refused 403 and never reaches the reader", async () => {
    requireRole.mockResolvedValue(forbidden());
    expect((await GET(getRequest())).status).toBe(403);
    expect(listInspections).not.toHaveBeenCalled();
  });

  it("never serializes a foreign stored report capability in the list response", async () => {
    const foreignKey =
      "documents/roadside-reports/org_2/2026/08/private.pdf";
    listInspections.mockResolvedValue({
      items: [{
        id: "insp_1",
        reportFileKey: foreignKey,
        reportFilename: "private.pdf",
      }],
      nextCursor: null,
    });

    const response = await GET(getRequest());
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.items).toEqual([{
      id: "insp_1",
      reportFilename: null,
      hasReport: false,
    }]);
    expect(JSON.stringify(body)).not.toContain(foreignKey);
    expect(body.items[0]).not.toHaveProperty("reportFileKey");
  });
});

describe("POST /api/safety/roadside", () => {
  it("pins requireRole(['admin','dispatcher']), calls the writer once, logs, returns 201 { inspection }", async () => {
    createInspection.mockResolvedValue({ ok: true, inspection: { id: "insp_1", reportNumber: "TX-2026-000123", level: 1, driverId: "drv_1" } });
    const res = await POST(postRequest(VALID));
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ inspection: expect.objectContaining({ id: "insp_1" }) });
    expect(requireRole).toHaveBeenCalledWith(["admin", "dispatcher"]);
    expect(createInspection).toHaveBeenCalledTimes(1);
    expect(createInspection).toHaveBeenCalledWith(expect.anything(), "org_1", expect.objectContaining(VALID));
    expect(logAction).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ action: "roadside.create", entityType: "RoadsideInspection", entityId: "insp_1" }), expect.anything());
  });

  it("400s a malformed body and a body naming the server-derived rollup (C-2: refused, never dropped) before the writer runs", async () => {
    expect((await POST(postRequest({ level: 1 }))).status).toBe(400);
    expect((await POST(postRequest({ ...VALID, outOfService: false, totalFineCents: 0 }))).status).toBe(400);
    expect((await POST(postRequest({ ...VALID, status: "Closed" }))).status).toBe(400);
    expect(createInspection).not.toHaveBeenCalled();
  });

  it("returns typed 400 for truncated JSON before the writer runs", async () => {
    const req = new NextRequest("http://local/api/safety/roadside", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: '{"reportNumber":',
    });
    const res = await POST(req);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "Invalid JSON" });
    expect(createInspection).not.toHaveBeenCalled();
  });

  it("a readonly/driver session is refused 403 and no write runs", async () => {
    requireRole.mockResolvedValue(forbidden());
    expect((await POST(postRequest(VALID))).status).toBe(403);
    expect(createInspection).not.toHaveBeenCalled();
  });

  it.each([
    ["driver-not-found", 404],
    ["truck-not-found", 404],
    ["driver-required", 422],
    ["report-number-active", 409],
  ])("a writer refusal %s maps to %i and does not log", async (code, status) => {
    createInspection.mockResolvedValue({ ok: false, refusal: { code, status, detail: { reportNumber: "X" } } });
    const res = await POST(postRequest(VALID));
    expect(res.status).toBe(status);
    expect(await res.json()).toEqual({ error: code, reportNumber: "X" });
    expect(logAction).not.toHaveBeenCalled();
  });

  it.each([
    ["23503 FK (subject deleted mid-flight)", Object.assign(new Error("violates foreign key constraint"), { code: "23503" }), 409, "subject-gone"],
    ["23505 unique", Object.assign(new Error("duplicate key value violates unique constraint"), { code: "23505" }), 409, "report-number-conflict"],
    ["40P01 deadlock", Object.assign(new Error("deadlock detected"), { code: "40P01" }), 503, "Try again"],
    ["23514 check", Object.assign(new Error("violates check constraint"), { code: "23514" }), 409, "stamp-invariant"],
  ])("classifies a thrown %s", async (_label, error, status, code) => {
    createInspection.mockRejectedValue(error);
    const res = await POST(postRequest(VALID));
    expect(res.status).toBe(status);
    expect((await res.json()).error).toBe(code);
    expect(captureError).not.toHaveBeenCalled();
  });

  it("MoneyError (the corrupt-column read path) and an unknown error are 500 + captureError", async () => {
    createInspection.mockRejectedValue(new MoneyError("deriveInspectionRollup: fineCents must be a non-negative integer"));
    expect((await POST(postRequest(VALID))).status).toBe(500);
    createInspection.mockRejectedValue(new Error("boom"));
    expect((await POST(postRequest(VALID))).status).toBe(500);
    expect(captureError).toHaveBeenCalledTimes(2);
  });
});
